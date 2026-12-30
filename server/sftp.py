"""원격 프로젝트의 파일 탭. PTY와 별개로 탭 하나가 SSH 연결 하나를 소유한다."""
from __future__ import annotations

import json
import posixpath
import secrets
from contextlib import suppress
from pathlib import Path

import anyio
import asyncssh
from fastapi import WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from .audit import audit
from .host_keys import CheckHost, FirstHostKey, host_files, read_hosts

CHUNK = 128 * 1024
IO_TIMEOUT = 20
PROMPT_TIMEOUT = 90
MAX_ENTRIES = 5000
LOST = (asyncssh.SFTPConnectionLost, asyncssh.SFTPNoConnection)


class RequestError(Exception):
    """클라이언트에 보낼 수 있는 고정 오류 코드."""


def _available_identities(names):
    return [name for name in names if Path(name).expanduser().is_file()]


async def _connect(target: str, transport=None, password=None, *, prompt_host=False):
    user, _, host = target.rpartition("@")
    # construct의 기본값(None)은 SSH 설정을 읽지 않는다. connect와 같은 기본 설정을
    # 미리 읽어 호스트별 UserKnownHostsFile과 HostKeyAlias를 검증에 반영한다.
    # 키는 실제 connect 단계에서 한 번만 읽는다. ()는 AsyncSSH의 기본 키 탐색이다.
    settings = await asyncssh.SSHClientConnectionOptions.construct(
        host=host, username=user or (), port=transport.port if transport and transport.port else (),
        config=(), agent_forwarding=False, client_keys=None,
    )
    if transport and transport.auth in ("auto", "password") and password:
        # AsyncSSH는 호스트 검증 후 서버가 해당 방식을 제안한 뒤에만 콜백을 호출한다.
        # SSH 설정에서 금지한 인증은 그대로 두고, 키가 통하면 비밀번호를 묻지 않는다.
        options = dict(preferred_auth=transport.preferred_auth, password=password,
                       connect_timeout=IO_TIMEOUT + PROMPT_TIMEOUT)
    else:
        options = dict(preferred_auth="publickey", password_auth=False, kbdint_auth=False)
    options["client_keys"] = ()
    if transport:
        identities = settings.config.get("IdentityFile")
        if transport.auth == "password":
            options.update(public_key_auth=False, client_keys=None, agent_path=None)
        elif transport.identity:
            options.update(client_keys=[str(Path.home() / ".ssh" / transport.identity)], agent_path=None)
        elif transport.auth == "auto" and identities:
            # 누락된 IdentityFile 하나로 다른 키나 비밀번호 인증까지 막지 않는다.
            # IdentitiesOnly가 켜진 경우 목록 밖의 키를 에이전트에서 꺼내지 않는다.
            keys = await anyio.to_thread.run_sync(_available_identities, identities)
            options["client_keys"] = None if not keys and settings.config.get("IdentitiesOnly") else keys
            options["ignore_encrypted"] = True
    try:
        paths = host_files(settings)
        trusted = await anyio.to_thread.run_sync(read_hosts, paths)
    except (OSError, ValueError):
        raise RequestError("host-file") from None
    check = CheckHost(trusted, paths, bool(settings.host_key_alias))
    try:
        return await asyncssh.connect(host, settings.port, options=settings, known_hosts=trusted,
                                      client_factory=lambda: check, **options)
    except asyncssh.HostKeyNotVerifiable:
        if prompt_host and check.first:
            raise check.first from None
        raise


def _name(value) -> str:
    if not isinstance(value, str) or value in ("", ".", "..") or "/" in value:
        raise RequestError("invalid")
    if "\x00" in value or len(value.encode("utf-8")) > 1024:
        raise RequestError("invalid")
    return value


def _new_name(value) -> str:
    name = _name(value)
    if "\\" in name or not name.strip():
        raise RequestError("invalid")
    return name


class FileTab:
    """한 요청에 한 응답. 다음 청크는 앞 청크가 소비된 뒤에만 요청한다."""

    def __init__(self, client, cwd: str):
        self.client = client
        self.cwd = cwd
        self.handle = None
        self.partial = None
        self.destination = None
        self.overwrite = False
        self.remaining = 0

    async def check_directory(self, client):
        # lstat은 마지막 이름만 확인한다. 목록을 연 뒤 상위 경로가 링크로
        # 바뀌었다면 새 경로의 동명 항목을 조작하지 않는다.
        if await client.realpath(self.cwd) != self.cwd:
            raise RequestError("directory-changed")

    async def remove_partial(self, client):
        if self.partial:
            await self.check_directory(client)
            with suppress(asyncssh.SFTPNoSuchFile):
                await client.remove(self.partial)
            self.partial = None

    async def reset(self):
        handle, self.handle = self.handle, None
        try:
            if handle:
                await handle.close()
        finally:
            await self.remove_partial(self.client)

    async def listing(self, path):
        directory = await self.client.realpath(path)
        rows = []
        async for entry in self.client.scandir(directory):
            if entry.filename in (".", ".."):
                continue
            attrs = entry.attrs
            kind = attrs.type
            if kind not in (asyncssh.FILEXFER_TYPE_DIRECTORY, asyncssh.FILEXFER_TYPE_REGULAR):
                continue
            if len(rows) >= MAX_ENTRIES:
                raise RequestError("too-many")
            rows.append({
                "name": entry.filename,
                "directory": kind == asyncssh.FILEXFER_TYPE_DIRECTORY,
                "size": attrs.size,
                "mtime": attrs.mtime,
                "permissions": None if attrs.permissions is None else attrs.permissions & 0o7777,
                "owner": attrs.owner or (str(attrs.uid) if attrs.uid is not None else None),
            })
        self.cwd = directory
        return {"type": "list", "path": directory, "entries": rows, "chunk": CHUNK}

    async def cd(self, msg):
        if "path" not in msg:
            name = msg.get("name")
            child = ".." if name == ".." else _name(name)
            return await self.listing(posixpath.join(self.cwd, child))

        # 경로 입력만 여러 단계를 허용한다. 홈은 SFTP 연결의 시작 위치다.
        path = msg["path"]
        if ("name" in msg or not isinstance(path, str) or not path.strip()
                or any(c in path for c in "\x00\r\n") or len(path.encode("utf-8")) > 4096):
            raise RequestError("invalid-path")
        if path == "~" or path.startswith("~/"):
            return await self.listing(path[2:].lstrip("/") or ".")
        return await self.listing(posixpath.join(self.cwd, path))

    async def unused_path(self, name):
        path = posixpath.join(self.cwd, _new_name(name))
        try:
            await self.client.lstat(path)
        except asyncssh.SFTPNoSuchFile:
            return path
        raise RequestError("exists")

    async def change(self, msg):
        await self.check_directory(self.client)
        op = msg["type"]
        if op == "mkdir":
            await self.client.mkdir(await self.unused_path(msg.get("name")))
            return {"type": "done"}

        path = posixpath.join(self.cwd, _name(msg.get("name")))
        attrs = await self.client.lstat(path)
        if attrs.type not in (asyncssh.FILEXFER_TYPE_DIRECTORY, asyncssh.FILEXFER_TYPE_REGULAR):
            raise RequestError("invalid")
        if op == "rename":
            # 사전 조회 뒤에 생긴 파일도 보존하도록 덮어쓰기 플래그 없이 요청한다.
            target = await self.unused_path(msg.get("new_name"))
            await self.client.rename(path, target)
        elif op == "delete":
            directory = attrs.type == asyncssh.FILEXFER_TYPE_DIRECTORY
            if msg.get("confirm") is not True or msg.get("directory") is not directory:
                raise RequestError("invalid")
            if directory:
                try:
                    await self.client.rmdir(path)
                except asyncssh.SFTPFailure:
                    # SFTP v3는 비어 있지 않은 폴더도 일반 실패로 알린다.
                    raise RequestError("rmdir") from None
            else:
                await self.client.remove(path)
        elif op == "chmod":
            mode = msg.get("mode")
            if type(mode) is not int or not 0 <= mode <= 0o777:
                raise RequestError("invalid")
            if attrs.permissions is None:
                raise RequestError("unsupported")
            # 선택한 아홉 권한만 바꾼다. 조회 후 링크로 바뀌어도 대상을 따라가지 않는다.
            await self.client.chmod(path, (attrs.permissions & 0o7000) | mode,
                                    follow_symlinks=False)
        return {"type": "done"}

    async def start(self, msg):
        await self.check_directory(self.client)
        path = posixpath.join(self.cwd, _name(msg.get("name")))
        try:
            attrs = await self.client.lstat(path)
        except asyncssh.SFTPNoSuchFile:
            attrs = None
        if attrs and attrs.type != asyncssh.FILEXFER_TYPE_REGULAR:
            raise RequestError("not-file")
        if msg["type"] == "get":
            if not attrs:
                raise RequestError("missing")
            self.handle = await self.client.open(path, "rb")
            self.remaining = (await self.handle.stat()).size
            if self.remaining is None:
                raise RequestError("unsupported")
            return {"type": "file", "size": self.remaining}

        size = msg.get("size")
        if type(size) is not int or not 0 <= size <= 2**53 - 1:
            raise RequestError("invalid")
        self.overwrite = msg.get("overwrite") is True
        if attrs and not self.overwrite:
            raise RequestError("exists")
        # 같은 디렉터리에서 배타적으로 생성한다. 마지막 확인 전에는 원본을 건드리지 않는다.
        temp = posixpath.join(self.cwd, ".wterm-" + secrets.token_hex(16) + ".part")
        # 원격에서 생성한 직후 응답이 끊겨도 이번 요청의 임시 경로를 기억한다.
        self.partial = temp
        try:
            self.handle = await self.client.open(
                temp, "xb", asyncssh.SFTPAttrs(permissions=0o600)
            )
        except LOST:
            raise
        except asyncssh.SFTPError:
            self.partial = None  # 서버가 생성을 거절한 파일은 소유하지 않는다.
            raise
        self.destination = path
        self.remaining = size
        return {"type": "ready"}

    async def process(self, frame):
        data = frame.get("bytes")
        if data is not None:
            if not self.partial or not 0 < len(data) <= min(CHUNK, self.remaining):
                raise RequestError("invalid")
            await self.handle.write(data)
            self.remaining -= len(data)
            return {"type": "ready"}
        text = frame.get("text", "")
        if len(text) > 4096:
            raise RequestError("invalid")
        try:
            msg = json.loads(text)
        except (ValueError, RecursionError):
            raise RequestError("invalid") from None
        if not isinstance(msg, dict):
            raise RequestError("invalid")
        op = msg.get("type")
        if op == "cancel":
            await self.reset()
            return {"type": "cancelled"}
        if self.handle is None:
            if op == "list":
                return await self.listing(self.cwd)
            if op == "cd":
                return await self.cd(msg)
            if op in ("get", "put"):
                return await self.start(msg)
            if op in ("mkdir", "rename", "delete", "chmod"):
                return await self.change(msg)
        elif op == "next" and not self.partial:
            if self.remaining:
                data = await self.handle.read(min(CHUNK, self.remaining))
                if not data:
                    raise RequestError("truncated")
                self.remaining -= len(data)
                return data
            await self.reset()
            return {"type": "done"}
        elif op == "finish" and self.partial and self.remaining == 0:
            await self.handle.close()
            self.handle = None
            await self.check_directory(self.client)
            # 표준 rename은 경합 중 생긴 파일을 보호한다. 덮어쓰기에는 원자적 교체만 허용한다.
            if self.overwrite:
                await self.client.posix_rename(self.partial, self.destination)
            else:
                await self.client.rename(self.partial, self.destination)
            self.partial = None
            return {"type": "done"}
        raise RequestError("invalid")


def error_code(exc):
    if isinstance(exc, RequestError):
        return str(exc)
    if isinstance(exc, asyncssh.HostKeyNotVerifiable):
        return "host-key"
    if isinstance(exc, (asyncssh.PermissionDenied, asyncssh.KeyImportError, asyncssh.KeyEncryptionError)):
        return "auth"
    if isinstance(exc, (asyncssh.ChannelOpenError, asyncssh.SFTPOpUnsupported)):
        return "unsupported"
    if isinstance(exc, asyncssh.SFTPPermissionDenied):
        return "denied"
    if isinstance(exc, asyncssh.SFTPFileAlreadyExists):
        return "exists"
    if isinstance(exc, asyncssh.SFTPNotADirectory):
        return "invalid-path"
    if isinstance(exc, asyncssh.SFTPDirNotEmpty):
        return "rmdir"
    if isinstance(exc, (asyncssh.SFTPNoSuchFile, asyncssh.SFTPNoSuchPath)):
        return "missing"
    if isinstance(exc, TimeoutError):
        return "timeout"
    if isinstance(exc, LOST):
        return "connection"
    if isinstance(exc, asyncssh.SFTPError):
        return "io"
    return "connection"


async def _cleanup(tab, project, host_key, ws, auth):
    with anyio.move_on_after(5, shield=True):
        with suppress(OSError, RequestError, asyncssh.Error):
            await tab.reset()
    if not tab.partial:
        return
    # 이전 소켓으로 remove를 보낼 수 없는 경우만 재접속한다. 전송 자체는 재시도하지
    # 않고, 인증과 호스트 키가 그대로일 때 이 전송에서 만든 경로 하나만 정리한다.
    if auth.is_authed(ws.cookies) and (not project.transport or project.transport.auth != "password"):
        with anyio.move_on_after(5, shield=True):
            with suppress(OSError, ValueError, RequestError, asyncssh.Error):
                async with await _connect(project.ssh, project.transport) as retry:
                    if host_key is not None and retry.get_server_host_key() == host_key:
                        async with retry.start_sftp_client() as client:
                            await tab.remove_partial(client)
    if tab.partial:
        audit("sftp-cleanup-error", project=project.name)


async def _prompt(ws, auth, message):
    if not auth.is_authed(ws.cookies):
        raise RequestError("auth")
    await ws.send_json(message)
    with anyio.fail_after(PROMPT_TIMEOUT):
        frame = await ws.receive()
    if frame["type"] == "websocket.disconnect":
        raise WebSocketDisconnect()
    reply = frame.get("text")
    if not reply or len(reply) > 4096 or not auth.is_authed(ws.cookies):
        raise RequestError("auth")
    return reply


async def open_connection(ws, project, auth):
    async def connect(*, first):
        async def password():
            # 사용자가 입력하는 시간은 네트워크 시간 제한과 별개다.
            scope.deadline = anyio.current_time() + PROMPT_TIMEOUT
            try:
                return await _prompt(ws, auth, {"type": "password"})
            finally:
                scope.deadline = anyio.current_time() + IO_TIMEOUT

        with anyio.fail_after(IO_TIMEOUT) as scope:
            return await _connect(project.ssh, project.transport, password, prompt_host=first)

    try:
        return await connect(first=True)
    except FirstHostKey as candidate:
        if not candidate.can_save():
            raise RequestError("host-custom") from None
        fingerprint = candidate.key.get_fingerprint("sha256")
        raw = await _prompt(ws, auth, {
            "type": "host-key", "host": candidate.host, "port": candidate.port,
            "algorithm": candidate.key.get_algorithm(), "fingerprint": fingerprint,
        })
        try:
            choice = json.loads(raw)
        except (ValueError, RecursionError):
            choice = None
        if choice != {"type": "trust-host", "fingerprint": fingerprint}:
            raise RequestError("cancelled")
        try:
            await anyio.to_thread.run_sync(candidate.save)
        except OSError:
            raise RequestError("host-file") from None
        audit("sftp-host-approved", project=project.name)
    # 승인 후에도 새 연결에서 다시 검증한다. 키가 다르면 재승인을 제안하지 않는다.
    return await connect(first=False)


async def serve(ws: WebSocket, project, auth, images):
    """접근 검사를 마친 소켓에서만 연다. 브라우저는 목적지·계정·키를 전달하지 않는다."""
    connection = tab = None
    source = images.attach(ws, project)
    try:
        connection = await open_connection(ws, project, auth)
        with anyio.fail_after(IO_TIMEOUT):
            host_key = connection.get_server_host_key()
            client = await connection.start_sftp_client()
            tab = FileTab(client, project.path)
            listing = await tab.listing(tab.cwd)
            source.bind_files(client, tab.cwd)
            await ws.send_json(dict(listing, image_source=source.id))
        while True:
            with anyio.fail_after(IO_TIMEOUT if tab.handle else None):
                frame = await ws.receive()
            if frame["type"] == "websocket.disconnect":
                break
            if not auth.is_authed(ws.cookies):
                await ws.close(code=4401)
                break
            with anyio.fail_after(IO_TIMEOUT):
                try:
                    result = await tab.process(frame)
                except LOST:
                    raise
                except (RequestError, asyncssh.SFTPError, UnicodeError) as exc:
                    await tab.reset()
                    result = {"type": "error", "code": error_code(exc)}
                if isinstance(result, bytes):
                    await ws.send_bytes(result)
                else:
                    await ws.send_json(result)
    except WebSocketDisconnect:
        pass
    except RuntimeError:
        # 로그아웃/만료로 watchdog이 먼저 닫은 경우에만 무시한다.
        if ws.application_state != WebSocketState.DISCONNECTED:
            raise
    except (RequestError, asyncssh.Error, OSError, ValueError) as exc:
        reason = error_code(exc)
        audit("sftp-error", project=project.name, reason=reason)
        with suppress(WebSocketDisconnect, RuntimeError, OSError):
            await ws.close(code=4411, reason=reason)
    finally:
        try:
            # 전송 파일 정리를 기다리는 도중에도 이미지 읽기가 계속되지 않게 한다.
            await images.detach(source)
            if tab:
                await _cleanup(tab, project, host_key, ws, auth)
        finally:
            if connection:
                connection.close()
                with anyio.move_on_after(3, shield=True):
                    await connection.wait_closed()
