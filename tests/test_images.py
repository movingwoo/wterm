"""임시 로컬 셸과 OpenSSH 서버에서 이미지 소켓과 원본 탭의 수명을 검증한다."""
import base64
import json
import os
import zlib

import pytest
from websockets.exceptions import InvalidStatus

from server.image_files import MAX_BYTES, ImageError, check_image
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
    row = {"name": "원래 폴더", "method": "shell", "path": str(root)}
    key = c.post("/api/connections", json=row).raise_for_status().json()["id"]
    with ws_connect(server, "/ws/" + key, token=token) as shell:
        shell_source(shell)
        c.put("/api/connections/" + key, json=dict(row, path=str(tmp_path))).raise_for_status()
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
