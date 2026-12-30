"""임시 로컬 셸과 OpenSSH 서버에서 이미지 소켓과 원본 탭의 수명을 검증한다."""
import asyncio
import base64
import json
import os
import zlib
from types import SimpleNamespace
from unittest.mock import AsyncMock

import asyncssh
import pytest
from starlette.websockets import WebSocketState
from websockets.exceptions import InvalidStatus

from server import images
from server.config import Project
from server.image_files import MAX_BYTES, ImageError, check_image, check_path
from server.session import Session
from test_sftp import URL as FILES, loopback_ssh, rejected, remote, request, response
from test_ws import end_shell, recv_until, send_line, ws_connect

URL = "/api/images/ws"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8A"
    "AQUBAScY42YAAAAASUVORK5CYII="
)


def shell_source(ws):
    while True:
        data = ws.recv(timeout=10)
        if isinstance(data, str):
            return json.loads(data)["image_source"]


def send(ws, source, path, *reuse):
    ws.send(json.dumps({"source": source, "path": str(path), "reuse": reuse}))


def test_only_image_socket_skips_deflate(start_server, project_dir):
    server = start_server()
    token = server.login()
    file = project_dir / "Screenshot 2026-12-27 at 10.03.25\u202fAM.png"
    file.write_bytes(PNG)
    with ws_connect(server, "/ws/demo", token=token) as shell, ws_connect(server, URL, token=token) as ws:
        assert "permessage-deflate" in shell.response.headers["Sec-WebSocket-Extensions"]
        assert "Sec-WebSocket-Extensions" not in ws.response.headers
        send(ws, shell_source(shell), file)
        assert ws.recv(timeout=10) == PNG
        end_shell(shell)


def test_image_root_cannot_be_replaced_before_first_request(start_server, tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "other.png").write_bytes(PNG)
    server = start_server(projects=[{"name": "demo", "path": str(root)}])
    token = server.login()
    with ws_connect(server, "/ws/demo", token=token) as shell, ws_connect(server, URL, token=token) as ws:
        key = shell_source(shell)
        send_line(shell, "printf 'ready-%s' local")
        recv_until(shell, "ready-local")
        root.rename(tmp_path / "moved")
        root.symlink_to(outside)
        send(ws, key, outside / "other.png")
        assert response(ws)["code"] == "outside"
    with ws_connect(server, "/ws/demo", token=token) as shell, ws_connect(server, URL, token=token) as ws:
        key = shell_source(shell)
        send(ws, key, outside / "other.png")
        assert response(ws)["code"] == "outside"
        # 원래 이름에 다른 디렉터리를 만든 경우에도 기존 셸의 권한을 넘기지 않는다.
        root.unlink()
        outside.rename(root)
        send(ws, key, root / "other.png")
        assert response(ws)["code"] == "outside"
        end_shell(shell)


def test_image_access_follows_attachment(start_server, project_dir):
    server = start_server()
    token = server.login()
    path = project_dir / "공백 #1.PNG"
    path.write_bytes(PNG)
    with pytest.raises(InvalidStatus) as exc:
        ws_connect(server, URL, token=token, origin="https://other.invalid")
    assert exc.value.response.status_code == 403
    with ws_connect(server, URL) as ws:
        rejected(ws, 4401)
    with ws_connect(server, URL, token=token) as ws:
        ws.send(b"unexpected")
        rejected(ws, 4400)
    with ws_connect(server, "/ws/demo", token=token) as shell:
        key = shell_source(shell)
        with ws_connect(server, URL, token=server.login()) as ws:
            send(ws, key, path)
            rejected(ws, 4404)
        with ws_connect(server, URL, token=token) as ws:
            send(ws, key, path)
            assert ws.recv(timeout=10) == PNG
            shell.close()
            rejected(ws, 4404)
    with ws_connect(server, "/ws/demo", token=token) as shell:
        new = shell_source(shell)
        assert new != key
        with ws_connect(server, URL, token=token) as ws:
            send(ws, key, path)
            rejected(ws, 4404)
        with ws_connect(server, URL, token=token) as ws:
            send(ws, new, path)
            assert ws.recv(timeout=10) == PNG
            c = server.client(cookies={"wterm_token": token})
            c.post("/api/logout").raise_for_status()
            rejected(ws, 4401)
    assert key not in server.output()
    assert path.name not in (server.root / "logs/wterm-audit.log").read_text()
    with ws_connect(server, "/ws/demo", token=server.login()) as shell:
        shell_source(shell)
        end_shell(shell)


def test_saved_image_root_survives_edit_and_reattach(start_server, tmp_path):
    server = start_server()
    token = server.login()
    c = server.client(cookies={"wterm_token": token})
    root = tmp_path / "original"
    root.mkdir()
    (root / "original.png").write_bytes(PNG)
    (tmp_path / "outside.png").write_bytes(PNG)
    alias = tmp_path / "link"
    alias.symlink_to(root)
    row = {"name": "원래 폴더", "method": "shell", "path": str(alias)}
    key = c.post("/api/connections", json=row).raise_for_status().json()["id"]
    with ws_connect(server, "/ws/" + key, token=token) as shell:
        shell_source(shell)
        c.put("/api/connections/" + key, json=dict(row, path=str(tmp_path))).raise_for_status()
        alias.unlink()
        alias.symlink_to(tmp_path)
    with ws_connect(server, "/ws/" + key, token=token) as shell, ws_connect(server, URL, token=token) as ws:
        source = shell_source(shell)
        send(ws, source, tmp_path / "outside.png")
        assert response(ws)["code"] == "outside"
        send(ws, source, root / "original.png")
        assert ws.recv(timeout=10) == PNG
        end_shell(shell)
    c.delete("/api/connections/" + key).raise_for_status()


def test_local_image_restrictions(start_server, project_dir):
    root = project_dir
    other = root.with_name(root.name + "-other")
    other.mkdir()
    (other / "outside.png").write_bytes(PNG)
    (root / "alias.png").symlink_to(other / "outside.png")
    (root / "dir").symlink_to(other)
    os.mkfifo(root / "fifo.png")
    (root / "folder.png").mkdir()
    (root / "image.png").write_bytes(PNG)
    (root / "fake.jpg").write_bytes(PNG)
    (root / "truncated.png").write_bytes(PNG[:33])
    (root / "fake.png").write_bytes(b"<svg onload='alert(1)'></svg>" * 4)
    (root / "huge.png").write_bytes(PNG[:16] + (5000).to_bytes(4, "big") * 2 + PNG[24:])
    with (root / "long.png").open("wb") as f:
        f.truncate(MAX_BYTES + 1)
    server = start_server()
    token = server.login()
    with ws_connect(server, "/ws/demo", token=token) as shell, ws_connect(server, URL, token=token) as ws:
        source = shell_source(shell)
        for path, code in (
            ("image.png", "invalid-path"), (str(root) + "//image.png", "invalid-path"),
            (root / "../outside.png", "invalid-path"), (root / "line\nbreak.png", "invalid-path"),
            (root / "file.svg", "format"), (other / "outside.png", "outside"),
            (root / "fifo.png", "not-file"), (root / "missing.png", "missing"),
            (root / "fake.png", "format"), (root / "fake.jpg", "format"),
            (root / "truncated.png", "format"),
            (root / "huge.png", "large"), (root / "long.png", "large"),
        ):
            send(ws, source, path)
            assert response(ws) == {"type": "error", "code": code}, path
        for path in ("alias.png", "dir/outside.png", "folder.png"):
            send(ws, source, root / path)
            assert response(ws)["type"] == "error"
        send(ws, source, root / "image.png")
        assert ws.recv(timeout=10) == PNG
        end_shell(shell)
        rejected(ws, 4404)


def test_image_ssh_root_cannot_follow_new_symlink(remote):
    server, root = remote
    other = root.parent / "outside"
    other.mkdir()
    (other / "other.png").write_bytes(PNG)
    token = server.login()
    with ws_connect(server, "/ws/demo", token=token) as shell, ws_connect(server, URL, token=token) as ws:
        key = shell_source(shell)
        send_line(shell, "printf 'ready-%s' ssh")
        recv_until(shell, "ready-ssh")
        root.rename(root.parent / "moved")
        root.symlink_to(other)
        for path in (other / "other.png", root / "other.png"):
            send(ws, key, path)
            assert response(ws)["code"] == "outside"
        end_shell(shell)


def test_image_via_ssh_and_file_tab(remote):
    server, root = remote
    token = server.login()
    file = root / "한글.png"
    file.write_bytes(PNG)
    chunk = b"tEXtDescription\0" + b"a" * 500_000
    large = (PNG[:33] + (len(chunk) - 4).to_bytes(4, "big") + chunk
             + zlib.crc32(chunk).to_bytes(4, "big") + PNG[33:])
    (root / "large.png").write_bytes(large)
    (root / "sub").mkdir()
    (root / "link.png").symlink_to(file)
    (root / "alias").symlink_to(root)
    with ws_connect(server, "/ws/demo", token=token) as shell:
        key = shell_source(shell)
        send_line(shell, "printf 'ready-%s' ssh")
        recv_until(shell, "ready-ssh")
        with ws_connect(server, URL, token=token) as ws:
            send(ws, key, root / "large.png")
            assert ws.recv(timeout=10) == large
            for path in (root / "link.png", root / "alias" / file.name, root.parent / "bad.png"):
                send(ws, key, path)
                assert response(ws)["code"] in ("not-file", "outside")
            send(ws, key, file)
            assert ws.recv(timeout=10) == PNG
        with ws_connect(server, FILES, token=token) as files:
            listing = response(files)
            file_key = listing["image_source"]
            # 이 시점부터 새 SFTP 로그인은 실패한다. 열린 파일 탭의 전송도 계속돼야 한다.
            (root.parent / ".ssh" / "test.pub").unlink()
            assert request(files, "get", name=file.name)["size"] == len(PNG)
            with ws_connect(server, URL, token=token) as ws:
                send(ws, key, file, file_key)
                assert ws.recv(timeout=10) == PNG
            files.send('{"type":"next"}')
            assert files.recv(timeout=10) == PNG
            assert request(files, "next")["type"] == "done"
            assert request(files, "cd", name="sub")["path"] == str(root / "sub")
            with ws_connect(server, URL, token=token) as ws:
                send(ws, file_key, file)
                assert ws.recv(timeout=10) == PNG
                send(ws, file_key, root.parent / "outside.png")
                assert response(ws)["code"] == "outside"
                files.close()
                rejected(ws, 4404)
        end_shell(shell)


def test_image_sftp_unavailable(start_server):
    with loopback_ssh(subsystem=False) as (root, config):
        server = start_server(**config)
        token = server.login()
        with ws_connect(server, "/ws/demo", token=token) as shell, ws_connect(server, URL, token=token) as ws:
            send(ws, shell_source(shell), root / "demo.png")
            assert rejected(ws, 4411) == "unsupported"
            end_shell(shell)


def test_remote_image_read_lifetime(monkeypatch):
    """실제 SFTP 파일 읽기를 중간에 멈춰 취소 시점과 빌린 연결의 수명을 확인한다."""
    async def exercise(root):
        file = root / "slow.png"
        file.write_bytes(PNG)
        project = Project("demo", str(root), ssh="wt-probe")
        auth = SimpleNamespace(is_authed=lambda cookies: True, same_login=lambda a, b: True)
        hub = images.ImageHub(auth)
        owner = SimpleNamespace(application_state=WebSocketState.CONNECTED)
        shell = Session("demo#shell", project.path, 30, ssh=project.ssh)
        shell.websocket, shell.alive = owner, True
        config = str(root.parent / ".ssh" / "config")

        async def connect():
            return await asyncssh.connect(project.ssh, config=config, agent_path=None)

        dedicated = []

        async def open_dedicated(*_):
            dedicated.append(await connect())
            return dedicated[-1]

        monkeypatch.setattr(images.sftp, "open_connection", open_dedicated)
        started = asyncio.Event()
        cancelled = asyncio.Event()

        async def delayed_read(*_):
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise

        def viewer(source, reuse):
            msg = json.dumps({"source": source.id, "path": str(file), "reuse": reuse})
            ws = AsyncMock()
            ws.receive.side_effect = [{"type": "websocket.receive", "text": msg},
                                      {"type": "websocket.disconnect"}]
            return ws

        async with await connect() as connection:
            files = hub.attach(owner, project)
            client = await connection.start_sftp_client()
            files.bind_files(client, project.path)
            for reuse in ([], [files.id]):
                started.clear()
                cancelled.clear()
                source = hub.attach(owner, project, shell)
                ws = viewer(source, reuse)
                with monkeypatch.context() as delay:
                    delay.setattr(asyncssh.SFTPClientFile, "read", delayed_read)
                    task = asyncio.create_task(hub.serve(ws))
                    await asyncio.wait_for(started.wait(), 5)
                    await hub.detach(source)
                    await asyncio.wait_for(asyncio.shield(task), 5)
                assert cancelled.is_set()
                ws.close.assert_awaited_once_with(code=4404)
                ws.send_bytes.assert_not_awaited()
                assert await client.realpath(project.path) == project.path
            assert len(dedicated) == 1 and dedicated[0].is_closed()

            # 파일 탭의 소켓과 SSH 연결을 유지한 채 원격 SFTP 채널만 닫는다.
            client.exit()
            await client.wait_closed()
            source = hub.attach(owner, project, shell)
            ws = viewer(source, [files.id])
            await hub.serve(ws)
            ws.send_bytes.assert_awaited_once_with(PNG)
            assert len(dedicated) == 2 and dedicated[1].is_closed()
            await hub.detach(source)
            await hub.detach(files)

    with loopback_ssh() as (root, _):
        asyncio.run(exercise(root))


@pytest.mark.parametrize("ext, header", [
    ("jpg", bytes.fromhex("ffd8 ffe1 0004 1234 ffc0 000b 08 0001 0001 01 011100 ffda 0008 010100003f00 ffd9")),
    ("gif", base64.b64decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")),
    ("webp", b"RIFF\x16\0\0\0WEBPVP8L\x0a\0\0\0\x2f"),
    ("webp", b"RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0"),
    ("webp", b"RIFF\x16\0\0\0WEBPVP8 \x0a\0\0\0\0\0\0\x9d\x01\x2a\x01\0\x01\0"),
])
def test_image_headers(ext, header):
    check_image("file." + ext, header.ljust(30, b"\0"))
    with pytest.raises(ImageError, match="format"):
        check_image("file." + ext, header[:8])
    with pytest.raises(ImageError, match="format"):
        check_image("file." + ext, b"X" + header[1:] + b"\0" * 30)


def test_image_path_unicode_spaces_and_controls():
    check_path("/Screenshot 2026-12-27 at 10.03.25\u202fAM.png")
    check_path("/새\u00a0그림\u30001.png")
    for char in ("\x00", "\n", "\x7f", "\x85", "\u2028", "\u2029", "\u202e", "\ud800"):
        with pytest.raises(ImageError, match="invalid-path"):
            check_path("/a" + char + "b.png")


def test_gif_checks_all_frame_boundaries():
    gif = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")
    header, frame = gif[:19], gif[19:-1]
    # 주석 안의 구분 기호와 지역 색상표를 프레임 헤더로 해석하지 않는다.
    comment = b"\x21\xfe\x02,;\0"
    local = frame[:9] + b"\x80" + gif[13:19] + frame[10:]
    check_image("ok.gif", header + comment + local + frame + b";")
    for bad in (
        frame[:5] + b"\x02\0\x02\0" + frame[9:],
        frame[:1] + b"\x01" + frame[2:],
        frame[:3] + b"\x01" + frame[4:],
        frame[:5] + b"\x00" + frame[6:],
        frame[:-1], frame[:9], comment[:-1], local[:14],
    ):
        with pytest.raises(ImageError, match="format"):
            check_image("bad.gif", header + frame + bad + b";")
    with pytest.raises(ImageError, match="large"):
        check_image("large.gif", header + frame[:5] + (5000).to_bytes(2, "little") * 2 + frame[9:] + b";")
