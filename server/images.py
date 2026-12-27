"""이미지 소켓을 브라우저에서 이미 연 셸이나 파일 탭 하나에 묶는다."""
from __future__ import annotations

import asyncio
import errno
import json
import os
import secrets
from contextlib import suppress
from dataclasses import dataclass, field

import anyio
import asyncssh
from fastapi import WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from . import sftp
from .auth import AuthManager
from .config import Project
from .image_files import ImageError, check_image, check_path, read_local, read_remote
from .session import Session


@dataclass
class ImageSource:
    owner: WebSocket
    project: Project
    session: Session | None = None
    id: str = field(default_factory=lambda: secrets.token_hex(16))
    viewer: WebSocket | None = None
    client: asyncssh.SFTPClient | None = None
    root: str | None = None

    def active(self, ws: WebSocket, auth: AuthManager) -> bool:
        if self.owner.application_state != WebSocketState.CONNECTED or not auth.same_login(self.owner, ws):
            return False
        shell = self.session
        if shell is None:
            return self.client is not None
        return shell.websocket is self.owner and shell.alive and not shell.terminating


class ImageHub:
    def __init__(self, auth: AuthManager):
        self.auth = auth
        self.sources: dict[str, ImageSource] = {}
        self._reads = asyncio.Semaphore(4)

    def attach(self, ws: WebSocket, project: Project, session: Session | None = None) -> ImageSource:
        source = ImageSource(ws, project, session)
        self.sources[source.id] = source
        return source

    async def detach(self, source: ImageSource):
        self.sources.pop(source.id, None)
        if source.viewer:
            with suppress(RuntimeError, OSError, WebSocketDisconnect):
                await self._close_inactive(source.viewer)

    async def _close_inactive(self, ws):
        # 로그아웃 때 원본 탭이 먼저 닫혀도 이미지 소켓에는 인증 만료를 알린다.
        await ws.close(code=4404 if self.auth.is_authed(ws.cookies) else 4401)

    def _shared_client(self, source, ws, ids):
        # 파일 탭의 핸들, 큐, 작업 폴더에는 접근하지 않는다. 주소가 같아도 다른
        # 사용자, 포트, 키, 인증 설정 또는 로그인에서 열린 연결은 빌리지 않는다.
        if not isinstance(ids, list):
            return None
        for key in ids:
            other = self.sources.get(key) if isinstance(key, str) else None
            if (other and other.client and other.project.ssh == source.project.ssh
                    and other.project.transport == source.project.transport and other.active(ws, self.auth)):
                return other.client
        return None

    async def _read(self, source, client, path):
        async with self._reads:
            try:
                if source.project.ssh:
                    if source.root is None:
                        source.root = await client.realpath(source.project.path)
                    data = await read_remote(client, source.root, path)
                else:
                    if source.root is None:
                        source.root = await anyio.to_thread.run_sync(os.path.realpath, source.project.path)
                    data = await anyio.to_thread.run_sync(read_local, source.root, path)
            except sftp.LOST:
                raise
            except asyncssh.SFTPError as exc:
                raise ImageError(sftp.error_code(exc)) from None
            except FileNotFoundError:
                raise ImageError("missing") from None
            except UnicodeError:
                raise ImageError("invalid-path") from None
            except OSError as exc:
                if exc.errno in (errno.ELOOP, errno.ENOTDIR):
                    raise ImageError("outside") from None
                raise ImageError("denied") from None
            await anyio.to_thread.run_sync(check_image, path, data)
            return data

    async def _request(self, ws, source):
        with anyio.fail_after(sftp.IO_TIMEOUT if source is None else None):
            frame = await ws.receive()
        if frame["type"] == "websocket.disconnect":
            return None
        if not self.auth.is_authed(ws.cookies):
            await ws.close(code=4401)
            return None
        raw = frame.get("text") or ""
        try:
            msg = json.loads(raw) if len(raw) <= 16384 else None
        except (ValueError, RecursionError):
            msg = None
        if not isinstance(msg, dict) or not isinstance(msg.get("source"), str):
            await ws.close(code=4400)
            return None
        target = self.sources.get(msg["source"])
        if (not target or not target.active(ws, self.auth)
                or (source is not None and (target is not source or source.viewer is not ws))):
            await self._close_inactive(ws)
            return None
        if source is None:
            previous = target.viewer
            target.viewer = ws
            if previous:
                with suppress(RuntimeError, OSError, WebSocketDisconnect):
                    await previous.close(code=4000)
        return target, msg

    async def serve(self, ws: WebSocket):
        source = connection = client = None
        try:
            while request := await self._request(ws, source):
                source, msg = request
                path = msg.get("path")
                try:
                    check_path(path)
                    remote = source.client or client
                    if source.project.ssh and not remote:
                        remote = self._shared_client(source, ws, msg.get("reuse"))
                        if not remote:
                            # 연결은 이 셸 탭의 이미지 소켓이 닫힐 때까지만 유지한다.
                            connection = await sftp.open_connection(ws, source.project, self.auth)
                            with anyio.fail_after(sftp.IO_TIMEOUT):
                                remote = client = await connection.start_sftp_client()
                    if source.viewer is not ws or not source.active(ws, self.auth):
                        await self._close_inactive(ws)
                        return
                    with anyio.fail_after(sftp.IO_TIMEOUT):
                        data = await self._read(source, remote, path)
                except ImageError as exc:
                    await ws.send_json({"type": "error", "code": str(exc)})
                    continue
                if source.viewer is not ws or not source.active(ws, self.auth):
                    await self._close_inactive(ws)
                    return
                await ws.send_bytes(data)
                del data
        except WebSocketDisconnect:
            pass
        except RuntimeError:
            if ws.application_state != WebSocketState.DISCONNECTED:
                raise
        except (sftp.RequestError, asyncssh.Error, OSError, ValueError, TimeoutError) as exc:
            with suppress(WebSocketDisconnect, RuntimeError, OSError):
                await ws.close(code=4411, reason=sftp.error_code(exc))
        finally:
            if source and source.viewer is ws:
                source.viewer = None
            if connection:
                connection.close()
                with anyio.move_on_after(3, shield=True):
                    await connection.wait_closed()
