"""uv로 새 환경을 만드는 설치 검사. python -m pytest tests/check_install.py로 실행한다."""
import errno
import hashlib
import json
import os
import select
import shutil
import signal
import sqlite3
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


@pytest.mark.parametrize("failure", ["install", "replace"])
def test_recover_interrupted_update(tmp_path, failure):
    """실제 설치본 교체 도중 테스트 자식만 종료한다. 설치본의 Python 없이 복구한다."""
    from scripts import update

    root = extract_release(tmp_path)
    source = tmp_path / "new"
    shutil.copytree(root, source)
    manifest = json.loads((source / update.MANIFEST).read_bytes())
    for name, data in (("VERSION", b"999.0.0"), ("server/extra.py", b"")):
        (source / name).write_bytes(data)
        manifest[name] = hashlib.sha256(data).hexdigest()
    (source / update.MANIFEST).write_text(json.dumps(manifest))
    (root / "projects.json").write_text("{}")
    (root / "projects.json").chmod(0o600)
    install(root, answers=[])
    backups = root / "data/updates"
    backups.mkdir(parents=True)
    with sqlite3.connect(root / update.DB) as db:
        db.execute("CREATE TABLE marker(value)")
        db.execute("INSERT INTO marker VALUES ('original')")
    interrupt = """
import os, signal, sys
from pathlib import Path
from scripts import update
original = update.replace_file
def replace(source, target):
    original(source, target)
    if target.name == "VERSION":
        os.kill(os.getpid(), signal.SIGKILL)
def install(*args):
    os.kill(os.getpid(), signal.SIGTERM)
if sys.argv[1] == "replace":
    update.replace_file = replace
else:
    update.run = install
root = Path.cwd()
update.apply(root, root.parent / "new", root / "data/updates", yes=True)
"""
    child = subprocess.run([root / ".venv/bin/python", "-c", interrupt, failure], cwd=root,
                           stdin=subprocess.DEVNULL, timeout=30)
    assert child.returncode == -(signal.SIGKILL if failure == "replace" else signal.SIGTERM)
    backup, = backups.glob("backup-*")
    assert not (root / ".venv").exists()
    assert (backups / "pending").is_file()
    (root / "projects.json").write_text('{"port":9999}')
    (root / update.DB).unlink()
    (root / "server/updates.py").unlink()
    if failure == "install":
        assert (root / "server/extra.py").exists()
        command = [root / "update.sh", "--rollback", backup.name]
    else:
        (root / "update.sh").unlink()
        command = [backup / "update.sh", "--recover"]
    subprocess.run(command, cwd=tmp_path, check=True, input=b"n\n", timeout=30)
    assert (backups / "pending").exists() and not (root / ".venv").exists()
    subprocess.run([*command, "--yes"], cwd=tmp_path, check=True, timeout=60)
    assert not (backups / "pending").exists()
    assert update.inventory(root) == update.inventory(backup)
    assert not (root / "server/extra.py").exists()
    assert (root / "projects.json").read_text() == "{}"
    assert update.running_pid(root) is None
    assert (backup / ".venv/bin/python").is_file()
    subprocess.run([root / ".venv/bin/python", "-c", "import server.main"],
                   cwd=root, check=True, timeout=10)
    with sqlite3.connect(root / update.DB) as db:
        assert db.execute("SELECT value FROM marker").fetchone() == ("original",)


def test_update_restart_and_restore(tmp_path, monkeypatch):
    """임시 설치 경로에서 실제 stop.sh, install.sh, start.sh, --rollback을 확인한다."""
    import httpx
    from websockets.sync.client import connect
    from test_ws import end_shell, status_message
    from scripts import update
    from server import updates

    # 다른 설치 폴더의 시스템 서비스는 이 테스트에서 절대로 기동하지 않는다.
    if Path("/Library/LaunchDaemons/com.wterm.server.plist").exists() or (
        shutil.which("systemctl") and subprocess.run(
            ["systemctl", "cat", "wterm.service"], capture_output=True,
        ).returncode == 0
    ):
        pytest.skip("W-Term 감시자가 없는 환경에서만 직접 기동한다.")
    root = extract_release(tmp_path)
    port = free_port()
    config = json.dumps({"port": port, "host": "127.0.0.1"}).encode()
    (root / "projects.json").write_bytes(config)
    (root / "projects.json").chmod(0o600)
    previous = "0.0.1"
    (root / "VERSION").write_text(previous)
    manifest = json.loads((root / "RELEASE.json").read_bytes())
    manifest["VERSION"] = hashlib.sha256(previous.encode()).hexdigest()
    (root / "RELEASE.json").write_text(json.dumps(manifest))
    install(root, answers=[])

    dist = Path(os.environ.get("WTERM_RELEASE_DIR", tmp_path / "dist")).resolve()
    version = package_release.version()
    release = {"version": version, "assets": {p.name: None for p in dist.iterdir()}}
    monkeypatch.setattr(update, "ROOT", root)
    monkeypatch.setattr(updates, "CURRENT", previous)
    monkeypatch.setattr(updates, "latest_release", lambda: release)
    monkeypatch.setattr(updates, "download", lambda url, *_a, **_kw: (dist / Path(url).name).read_bytes())
    monkeypatch.setattr(sys, "argv", ["update.sh", "--yes"])
    origin = f"http://127.0.0.1:{port}"
    with httpx.Client(base_url=origin, headers={"Origin": origin}, trust_env=False) as client:
        try:
            update.start(root)
            old_pid = update.running_pid(root)
            item = {"name": "테스트", "method": "shell"}
            connection = client.post("/api/connections", json=item).raise_for_status().json()
            update.main()
            assert update.running_pid(root) != old_pid
            assert client.get("/api/updates").json()["current"] == version
            assert client.get("/api/connections").json()["connections"][0]["name"] == "테스트"
            backup, = (root / "data/updates").glob("backup-*")
            assert stat.S_IMODE(backup.stat().st_mode) == 0o700
            client.post("/api/connections", json=dict(item, name="두 번째")).raise_for_status()
            # 백업에 없던 셸 번호를 발급해 둔다. 복구 후에도 이 주소는 재사용할 수 없다.
            shell = origin.replace("http:", "ws:") + "/ws/" + connection["id"] + "?session=new"

            def check_number(expected):
                with connect(shell, origin=origin, open_timeout=10) as ws:
                    status_message(ws)
                    rows = client.get("/api/connections").json()["connections"]
                    row = next(row for row in rows if row["id"] == connection["id"])
                    assert row["sessions"] == [expected]
                    end_shell(ws)

            check_number(2)
            subprocess.run([root / "update.sh", "--rollback", backup.name, "--yes"],
                           cwd=tmp_path, timeout=75, check=True)
            assert client.get("/api/updates").json()["current"] == previous
            assert len(client.get("/api/connections").json()["connections"]) == 1
            assert (root / "projects.json").read_bytes() == config
            check_number(3)
        finally:
            pid = update.running_pid(root)
            if pid:
                update.stop(root, pid)
