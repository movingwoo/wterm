"""실제 W-Term과 loopback OpenSSH를 연결한다. 운영 키나 원격 호스트는 쓰지 않는다."""
from __future__ import annotations

import asyncio
import json
import os
import pwd
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest
import asyncssh
from websockets.exceptions import ConnectionClosed, InvalidStatus

from conftest import PASSWORD, free_port
from server.auth import AuthManager
from server.config import Project
from server.sftp import FileTab, RequestError, _cleanup, _connect
from test_ws import end_shell, recv_until, send_line, status_message, ws_connect

URL = "/api/sftp/ws?project=demo"


@contextmanager
def loopback_ssh(*, subsystem=True):
    sshd = shutil.which("sshd") or "/usr/sbin/sshd"
    if os.geteuid() == 0 or not Path(sshd).is_file() or not shutil.which("ssh-keygen"):
        pytest.skip("비루트 사용자와 OpenSSH 서버가 필요함")
    # sshd가 authorized_keys의 모든 상위 경로 권한을 검사하므로 /tmp 대신 홈을 쓴다.
    with tempfile.TemporaryDirectory(prefix=".wterm-test-", dir=Path.home()) as tmp:
        home = Path(tmp)
        ssh = home / ".ssh"
        ssh.mkdir(mode=0o700)
        data = home / "sample"
        data.mkdir()
        port = free_port()
        user = pwd.getpwuid(os.getuid()).pw_name
        for key in ("server", "test", "other"):
            subprocess.run(
                ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(ssh / key)],
                check=True,
            )
        (ssh / "known_hosts").write_text(
            f"[127.0.0.1]:{port} " + (ssh / "server.pub").read_text()
        )
        # umask가 0002인 Linux에서도 파일 권한 검사 후 키 변경 검증까지 도달해야 한다.
        (ssh / "known_hosts").chmod(0o600)
        (ssh / "config").write_text(
            f"""Host wt-probe
    HostName 127.0.0.1
    Port {port}
    User {user}
    IdentitiesOnly yes
    IdentityFile "{ssh}/test"
    StrictHostKeyChecking yes
    UserKnownHostsFile "{ssh}/known_hosts"
    BatchMode yes
    ConnectTimeout 5
"""
        )
        config = home / "sshd_config"
        # 임시 sshd는 기본적으로 locale을 전달하지 않는다. 프로젝트별 환경 설정이
        # 없는 저장한 연결도 한글을 읽도록 테스트 서버 자체에 UTF-8을 설정한다.
        locale = "en_US.UTF-8" if sys.platform == "darwin" else "C.UTF-8"
        config.write_text(
            f"""ListenAddress 127.0.0.1
Port {port}
HostKey "{ssh}/server"
PidFile "{home}/pid"
AuthorizedKeysFile "{ssh}/test.pub"
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowUsers {user}
DisableForwarding yes
SetEnv HISTFILE=/dev/null LC_ALL={locale}
UsePAM no
PrintMotd no
""" + ("Subsystem sftp internal-sftp\n" if subsystem else "")
        )
        # OpenSSH는 passwd의 홈을 사용한다. 테스트 자식에만 -F로 같은 별칭을 준다.
        wrapper = home / "ssh"
        wrapper.write_text(
            '#!/bin/sh\nexec /usr/bin/ssh -F ' + shlex.quote(str(ssh / "config")) + ' "$@"\n'
        )
        wrapper.chmod(0o700)
        env = {"HOME": tmp, "PATH": tmp + os.pathsep + os.environ["PATH"], "SSH_AUTH_SOCK": None}
        # 테스트용 sshd는 사용자 locale을 전달하지 않는다. 원격 bash에서도 UTF-8로 읽는다.
        project = {
            "name": "demo", "ssh": "wt-probe", "path": str(data),
            "env": {"LC_ALL": locale},
        }
        with subprocess.Popen(
            [sshd, "-D", "-e", "-f", str(config)], stderr=subprocess.PIPE, text=True
        ) as proc:
            try:
                deadline = time.monotonic() + 5
                while not (home / "pid").exists():
                    assert proc.poll() is None, proc.stderr.read()
                    assert time.monotonic() < deadline
                    time.sleep(0.02)
                yield data, {"projects": [project], "env": env}
            finally:
                proc.terminate()
                proc.wait(5)


@pytest.fixture
def remote(start_server):
    with loopback_ssh() as (data, cfg):
        server = start_server(**cfg)
        try:
            yield server, data
        finally:
            server.stop()


def response(ws):
    return json.loads(ws.recv(timeout=10))


def request(ws, op, **fields):
    ws.send(json.dumps({"type": op, **fields}))
    return response(ws)


def rejected(ws, code):
    with pytest.raises(ConnectionClosed) as exc:
        ws.recv(timeout=10)
    assert exc.value.rcvd.code == code
    return exc.value.rcvd.reason


def test_sftp_origin_auth_and_remote_only(start_server):
    server = start_server()
    token = server.login()
    with pytest.raises(InvalidStatus) as exc:
        ws_connect(server, URL, token=token, origin="https://other.invalid")
    assert exc.value.response.status_code == 403
    with ws_connect(server, URL + "-unknown") as ws:
        rejected(ws, 4401)
    for url in (URL, URL + "-unknown"):
        with ws_connect(server, url, token=token) as ws:
            rejected(ws, 4404)


def test_shell_and_sftp_round_trip(remote):
    server, data = remote
    token = server.login()
    with ws_connect(server, "/ws/demo?agent=shell", token=token) as shell:
        status_message(shell)
        send_line(shell, "printf 'W-Term 한글\\n' > '한글 테스트.txt' && printf 'done-%s' a1")
        recv_until(shell, "done-a1")
        name = "한글 테스트.txt"
        assert (data / name).read_bytes() == "W-Term 한글\n".encode()
        (data / "새 폴더").mkdir()
        with ws_connect(server, URL, token=token) as ws:
            listing = response(ws)
            assert {f["name"] for f in listing["entries"]} == {name, "새 폴더"}
            assert not request(ws, "cd", name="새 폴더")["entries"]
            assert request(ws, "cd", name="..")["path"] == listing["path"]
            assert request(ws, "get", name="../bad")["code"] == "invalid"
            assert request(ws, "get", name=name)["size"] == (data / name).stat().st_size
            ws.send('{"type":"next"}')
            body = ws.recv(timeout=10)
            assert body == (data / name).read_bytes()
            assert request(ws, "next")["type"] == "done"
            for filename, payload in [
                ("사본.txt", body), ("empty", b""), ("binary", bytes(range(256)) * 1280),
            ]:
                assert request(ws, "put", name=filename, size=len(payload))["type"] == "ready"
                for offset in range(0, len(payload), listing["chunk"]):
                    ws.send(payload[offset:offset + listing["chunk"]])
                    assert response(ws)["type"] == "ready"
                assert request(ws, "finish")["type"] == "done"
                assert (data / filename).read_bytes() == payload
            shell.send(json.dumps({"type": "resize", "rows": 38, "cols": 93}))
            send_line(shell, "stty size")
            recv_until(shell, "38 93")
        send_line(shell, "printf 'still-%s' running")
        recv_until(shell, "still-running")
        end_shell(shell)
    audit_log = (server.root / "logs/wterm-audit.log").read_text()
    assert name not in audit_log and "W-Term 한글" not in audit_log


def wait_clean(data):
    deadline = time.monotonic() + 5
    while list(data.glob(".wterm-*.part")):
        assert time.monotonic() < deadline, "미완료 업로드가 남음"
        time.sleep(0.02)


def test_sftp_typed_paths(remote):
    server, data = remote
    nested = data / "한글 폴더" / "sub"
    nested.mkdir(parents=True)
    (nested / "file").write_text("keep")
    with ws_connect(server, URL, token=server.login()) as ws:
        assert response(ws)["path"] == str(data)
        for path, expected in [
            ("한글 폴더/sub", nested),
            ("../..", data),
            (str(nested) + "/", nested),
            (str(data), data),
            ("~/" + str(nested.relative_to(Path.home())), nested),
        ]:
            result = request(ws, "cd", path=path)
            assert result["path"] == str(expected)
        for invalid in ["", " ", None, 0, "a\0b", "a\nb", "a\rb"]:
            assert request(ws, "cd", path=invalid)["code"] == "invalid-path"
        assert request(ws, "cd", path="..", name="file")["code"] == "invalid-path"
        assert request(ws, "cd", name="../..")["code"] == "invalid"
        for path in ["missing", "file"]:
            assert request(ws, "cd", path=path)["type"] == "error"
            assert request(ws, "list")["path"] == str(nested)
        assert request(ws, "delete", name=str(nested / "file"), confirm=True, directory=False)["code"] == "invalid"
        assert (nested / "file").read_text() == "keep"


def test_replaced_directory_requires_review(remote):
    server, data = remote
    current, other, saved = (data / name for name in ("current", "other", "saved"))
    for folder in (current, other):
        folder.mkdir()
        (folder / "item").write_text(folder.name)
        (folder / "item").chmod(0o600)
    with ws_connect(server, URL, token=server.login()) as ws:
        response(ws)
        assert request(ws, "cd", path="current")["path"] == str(current)
        current.rename(saved)
        current.symlink_to(other, target_is_directory=True)
        for op, args in [
            ("delete", dict(directory=False, confirm=True)),
            ("chmod", dict(mode=0o777)),
            ("rename", dict(new_name="renamed")),
            ("mkdir", dict(name="created")),
            ("put", dict(size=1, overwrite=True)),
            ("get", {}),
        ]:
            result = request(ws, op, **{"name": "item", **args})
            assert result == {"type": "error", "code": "directory-changed"}
        assert request(ws, "list")["path"] == str(other)
    for folder, content in ((other, "other"), (saved, "current")):
        assert list(folder.iterdir()) == [folder / "item"]
        assert (folder / "item").read_text() == content
        assert (folder / "item").stat().st_mode & 0o777 == 0o600


def test_upload_cannot_finish_or_cleanup_in_replaced_directory(remote):
    server, data = remote
    current, other, saved = (data / name for name in ("current", "other", "saved"))
    current.mkdir()
    other.mkdir()
    (other / "item").write_text("keep")
    with ws_connect(server, URL, token=server.login()) as ws:
        response(ws)
        assert request(ws, "cd", name="current")["path"] == str(current)
        assert request(ws, "put", name="item", size=0, overwrite=True)["type"] == "ready"
        part, = current.glob(".wterm-*.part")
        decoy = other / part.name
        decoy.write_text("other")
        current.rename(saved)
        current.symlink_to(other, target_is_directory=True)
        ws.send(json.dumps({"type": "finish"}))
        assert rejected(ws, 4411) == "directory-changed"
    assert (other / "item").read_text() == "keep"
    assert decoy.read_text() == "other"


def test_file_management_and_metadata(remote):
    server, data = remote
    item = data / "관리 테스트.txt"
    item.write_bytes(b"payload")
    item.chmod(0o640)
    with ws_connect(server, URL, token=server.login()) as ws:
        row, = response(ws)["entries"]
        assert row["name"] == item.name
        assert row["mtime"] == int(item.stat().st_mtime)
        assert row["permissions"] == 0o640
        assert row["owner"] == str(item.stat().st_uid)
        assert request(ws, "mkdir", name="자료")["type"] == "done"
        assert request(ws, "mkdir", name="자료")["code"] == "exists"
        assert request(ws, "rename", name="자료", new_name="새 자료")["type"] == "done"
        folder = data / "새 자료"
        assert folder.is_dir()
        assert request(ws, "chmod", name=folder.name, mode=0o750)["type"] == "done"
        assert folder.stat().st_mode & 0o777 == 0o750
        assert request(ws, "chmod", name=item.name, mode=0o600)["type"] == "done"
        assert item.stat().st_mode & 0o777 == 0o600
        assert request(ws, "rename", name=item.name, new_name="변경.txt")["type"] == "done"
        assert not item.exists() and (data / "변경.txt").read_bytes() == b"payload"
        for name, directory in [("변경.txt", False), (folder.name, True)]:
            assert request(ws, "delete", name=name, directory=directory, confirm=True)["type"] == "done"
        assert not request(ws, "list")["entries"]
    log = (server.root / "logs/wterm-audit.log").read_text()
    assert "관리 테스트.txt" not in log and "변경.txt" not in log


def test_management_rejects_unsafe_changes(remote):
    server, data = remote
    original = data / "original"
    original.write_bytes(b"original")
    original.chmod(0o600)
    other = data / "other"
    other.write_bytes(b"other")
    (data / "link").symlink_to(original)
    folder = data / "folder"
    folder.mkdir()
    (folder / "keep").touch()
    with ws_connect(server, URL, token=server.login()) as ws:
        assert "link" not in {item["name"] for item in response(ws)["entries"]}
        for bad in ["", " ", ".", "..", "/abs", "../outside", "a/b", "a\\b", "a\0", 123, None]:
            assert request(ws, "mkdir", name=bad)["code"] == "invalid"
            assert request(ws, "rename", name=original.name, new_name=bad)["code"] == "invalid"
        for name in ["other", "folder", "link"]:
            assert request(ws, "rename", name=original.name, new_name=name)["code"] == "exists"
        for mode in [True, False, -1, 0o1000, 0o7777, "755", 12.5, None]:
            assert request(ws, "chmod", name=original.name, mode=mode)["code"] == "invalid"
        for name in ["link", "../original", "."]:
            assert request(ws, "chmod", name=name, mode=0o777)["code"] == "invalid"
            assert request(ws, "delete", name=name, directory=False, confirm=True)["code"] == "invalid"
        for consent, kind in [(False, False), (1, False), (True, True), (True, 0)]:
            assert request(ws, "delete", name=original.name, directory=kind, confirm=consent)["code"] == "invalid"
        assert request(ws, "delete", name=folder.name, directory=True, confirm=True)["code"] == "rmdir"
        assert request(ws, "put", name="pending", size=10)["type"] == "ready"
        assert request(ws, "delete", name=original.name, directory=False, confirm=True)["code"] == "invalid"
        wait_clean(data)
        assert request(ws, "list")["type"] == "list"
    assert (folder / "keep").is_file() and (data / "link").is_symlink()
    assert original.read_bytes() == b"original" and other.read_bytes() == b"other"
    assert original.stat().st_mode & 0o777 == 0o600


def test_missing_file_attributes():
    """목록에 없는 속성은 따로 조회하지 않고 미상으로 둔다."""
    attrs = asyncssh.SFTPAttrs(type=asyncssh.FILEXFER_TYPE_REGULAR)

    class Client:
        async def realpath(self, path):
            return path

        async def scandir(self, path):
            yield asyncssh.SFTPName(filename="item", attrs=attrs)

        async def lstat(self, path):
            return attrs

    tab = FileTab(Client(), "/")
    listing = asyncio.run(tab.listing("/"))
    assert listing["entries"] == [{
        "name": "item", "directory": False, "size": None, "mtime": None,
        "permissions": None, "owner": None,
    }]
    with pytest.raises(RequestError, match="unsupported"):
        asyncio.run(tab.change({"type": "chmod", "name": "item", "mode": 0o777}))


def test_sftp_overwrite_and_cleanup(remote):
    server, data = remote
    original = data / "original.txt"
    original.write_bytes(b"before")
    for action in ("cancel", "short", "disconnect", "logout", "finish"):
        http = server.client()
        http.post("/api/login", json={"password": PASSWORD})
        with ws_connect(server, URL, token=http.cookies["wterm_token"]) as ws:
            response(ws)
            put = {"name": original.name, "size": 5 if action == "finish" else 10}
            assert request(ws, "put", **put)["code"] == "exists"
            assert request(ws, "put", overwrite=True, **put)["type"] == "ready"
            ws.send(b"after")
            assert response(ws)["type"] == "ready"
            assert original.read_bytes() == b"before"
            assert len(list(data.glob(".wterm-*.part"))) == 1
            if action == "logout":
                assert http.post("/api/logout").status_code == 200
                rejected(ws, 4401)
            elif action == "cancel":
                assert request(ws, "cancel")["type"] == "cancelled"
            elif action == "short":
                assert request(ws, "finish")["code"] == "invalid"
            elif action == "finish":
                assert request(ws, "finish")["type"] == "done"
        wait_clean(data)
        assert original.read_bytes() == (b"after" if action == "finish" else b"before")


def test_sftp_failure_reasons(remote):
    server, data = remote
    ssh = data.parent / ".ssh"
    token = server.login()
    locked = data / "forbidden"
    locked.mkdir()
    protected = locked / "protected"
    protected.write_text("keep")
    protected.chmod(0o600)
    try:
        with ws_connect(server, URL, token=token) as ws:
            response(ws)
            assert request(ws, "cd", name=locked.name)["entries"][0]["name"] == protected.name
            locked.chmod(0)
            assert request(ws, "chmod", name=protected.name, mode=0o777)["code"] == "denied"
            locked.chmod(0o700)
            assert protected.stat().st_mode & 0o777 == 0o600
            assert request(ws, "cd", name="..")["path"] == str(data)
            locked.chmod(0)
            assert request(ws, "cd", name=locked.name)["code"] == "denied"
            assert request(ws, "list")["type"] == "list"
    finally:
        locked.chmod(0o700)
    config = ssh / "config"
    config.write_text(config.read_text().replace("/test\"", "/other\""))
    with ws_connect(server, URL, token=token) as ws:
        assert rejected(ws, 4411) == "auth"
    known = ssh / "known_hosts"
    known.write_text(known.read_text().split()[0] + " " + (ssh / "other.pub").read_text())
    with ws_connect(server, URL, token=token) as ws:
        assert rejected(ws, 4411) == "host-key"


def test_sftp_subsystem_unavailable(start_server):
    with loopback_ssh(subsystem=False) as (_, cfg):
        server = start_server(**cfg)
        with ws_connect(server, URL, token=server.login()) as ws:
            assert rejected(ws, 4411) == "unsupported"


def test_cleanup_after_ssh_transport_loss(monkeypatch):
    """브라우저 소켓보다 먼저 SSH가 끊겨도 이번 전송에서 만든 부분 파일만 회수한다."""
    async def interrupt(project):
        conn = await _connect(project.ssh)
        host_key = conn.get_server_host_key()
        try:
            tab = FileTab(await conn.start_sftp_client(), project.path)
            await tab.start({"type": "put", "name": "original", "size": 10, "overwrite": True})
            await tab.process({"bytes": b"part"})
            assert Path(tab.partial).exists()
        finally:
            conn.abort()
            await conn.wait_closed()
        await _cleanup(tab, project, host_key, SimpleNamespace(cookies={}), AuthManager(None))
        assert tab.partial is None

    with loopback_ssh() as (data, cfg):
        monkeypatch.setenv("HOME", str(data.parent))
        monkeypatch.delenv("SSH_AUTH_SOCK", raising=False)
        (data / "original").write_bytes(b"original")
        (data / ".wterm-other.part").write_bytes(b"other")
        asyncio.run(interrupt(Project(**cfg["projects"][0])))
        assert sorted(p.name for p in data.iterdir()) == [".wterm-other.part", "original"]
        assert (data / "original").read_bytes() == b"original"
