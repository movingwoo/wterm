"""uv로 새 환경을 만드는 설치 검사. python -m pytest tests/check_install.py로 실행한다."""
import errno
import json
import os
import select
import shutil
import stat
import subprocess
import sys
import termios
from pathlib import Path

import pytest

from conftest import PASSWORD, REPO_ROOT, _COPY_IGNORE, _spawn, _wait_ready, free_port
from scripts import package_release, setup_password


def install(root, *args, answers):
    # getpass가 테스트 실행자의 /dev/tty를 사용하지 않게 새 세션에서 실행한다.
    master, slave = os.openpty()
    proc = subprocess.Popen(
        [root / "install.sh", *args], cwd=root.parent, start_new_session=True,
        stdin=slave, stdout=slave, stderr=slave, env=dict(os.environ, UV_NO_PROGRESS="1"),
    )
    os.close(slave)
    output = bytearray()
    pending = iter(answers)
    try:
        while select.select([master], [], [], 120)[0]:
            try:
                chunk = os.read(master, 8192)
            except OSError as exc:
                if exc.errno == errno.EIO:  # Linux에서 PTY의 마지막 slave가 닫힘
                    break
                raise
            if not chunk:  # macOS
                break
            output.extend(chunk)
            if output.endswith(("비밀번호: ".encode(), "한 번 더 입력: ".encode())):
                assert not termios.tcgetattr(master)[3] & termios.ECHO
                os.write(master, (next(pending) + "\n").encode())
        assert proc.wait(timeout=5) == 0, output.decode(errors="replace")
    finally:
        os.close(master)
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)
    assert not list(pending)
    assert all(value.encode() not in output for value in answers if value)
    assert b"$argon2" not in output


def check_login(root, config, password, rejected):
    server = _spawn(root, config, None, python=root / ".venv/bin/python")
    try:
        _wait_ready(server)
        assert server.client().post("/api/login", json={"password": rejected}).status_code == 401
        server.login(password)
    finally:
        server.stop()


def extract_release(tmp_path):
    # CI에서는 Ubuntu에서 한 번 생성한 두 파일을 그대로 전달받아 각 OS에서 연다.
    if "WTERM_RELEASE_DIR" in os.environ:
        dist = Path(os.environ["WTERM_RELEASE_DIR"]).resolve()
    else:
        dist = tmp_path / "dist"
        package_release.build(dist)
    prefix = f"wterm-{package_release.version()}"
    if sys.platform == "darwin":
        folder = f"{prefix}-macos"
        checksum = ["shasum", "-a", "256"]
        unpack = ["unzip", "-q", dist / f"{folder}.zip"]
    else:
        folder = f"{prefix}-linux"
        checksum = ["sha256sum"]
        unpack = ["tar", "-xzf", dist / f"{folder}.tar.gz"]
    subprocess.run([*checksum, "-c", "SHA256SUMS"], cwd=dist, check=True)
    subprocess.run(unpack, cwd=tmp_path, check=True)
    root = tmp_path / folder
    assert not (root / "projects.json").exists()
    assert not (root / ".venv").exists()
    return root


@pytest.mark.parametrize("source", ["archive", "checkout"])
def test_install_and_change_password(tmp_path, source):
    if source == "archive":
        root = extract_release(tmp_path)
    else:
        root = shutil.copytree(REPO_ROOT, tmp_path / "wterm install", ignore=_COPY_IGNORE)
    path = root / "projects.json"
    install(root, answers=["", PASSWORD, "mismatch", PASSWORD, PASSWORD])
    config = json.loads(path.read_bytes())
    assert set(config) == {"password_hash"}
    assert config["password_hash"].startswith("$argon2id$")
    assert stat.S_IMODE(path.stat().st_mode) == 0o600

    config.update(
        host="127.0.0.1", port=free_port(),
        projects=[{"name": "로컬", "path": str(root), "env": {"PROJECT": "테스트"}}],
    )
    path.write_text(json.dumps(config), encoding="utf-8")
    check_login(root, config, PASSWORD, "invalid")
    before = path.read_bytes()
    subprocess.run(
        [root / "install.sh"], cwd=tmp_path, check=True, timeout=60,
        stdin=subprocess.DEVNULL, start_new_session=True,
    )
    assert path.read_bytes() == before

    # 터미널이 없을 때 파이프로 보낸 평문을 비밀번호로 사용하면 안 된다.
    result = subprocess.run(
        [root / "install.sh", "--set-password"], cwd=tmp_path, start_new_session=True,
        input=b"piped\npiped\n", capture_output=True, timeout=10,
    )
    assert result.returncode != 0
    assert path.read_bytes() == before

    new = "새 비밀번호 $ !"
    install(root, "--set-password", answers=[new, new])
    changed = json.loads(path.read_bytes())
    assert changed == {**config, "password_hash": changed["password_hash"]}
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    check_login(root, changed, new, PASSWORD)


def test_disabled_login_is_preserved_until_explicit_change(tmp_path, monkeypatch, capsys):
    path = tmp_path / "projects.json"
    monkeypatch.setattr(setup_password, "CONFIG_PATH", path)
    original = b'{"port": 9999, "password_hash": null}'
    path.write_bytes(original)
    setup_password.setup_password(change=False)
    assert "--set-password" in capsys.readouterr().out
    assert path.read_bytes() == original

    def cancel(prompt):
        raise KeyboardInterrupt

    monkeypatch.setattr(setup_password, "getpass", cancel)
    with pytest.raises(KeyboardInterrupt):
        setup_password.setup_password(change=True)
    assert path.read_bytes() == original
    monkeypatch.setattr(setup_password, "getpass", lambda prompt: PASSWORD)
    setup_password.setup_password(change=True)
    updated = json.loads(path.read_bytes())
    assert updated["port"] == 9999
    assert updated["password_hash"].startswith("$argon2id$")


@pytest.mark.parametrize("original", [None, b"{}"])
def test_concurrent_config_change_is_preserved(tmp_path, monkeypatch, original):
    path = tmp_path / "projects.json"
    monkeypatch.setattr(setup_password, "CONFIG_PATH", path)
    path.write_bytes(b'{"port": 9999}')
    with pytest.raises(FileExistsError):
        setup_password.save_config({}, original)
    assert path.read_bytes() == b'{"port": 9999}'
    assert list(tmp_path.iterdir()) == [path]
