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
from websockets.exceptions import ConnectionClosed, InvalidStatus

from conftest import PASSWORD, free_port
from server.auth import AuthManager
from server.config import Project
from server.sftp import FileTab, _cleanup, _connect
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
    locked.mkdir(mode=0)
    try:
        with ws_connect(server, URL, token=token) as ws:
            response(ws)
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
