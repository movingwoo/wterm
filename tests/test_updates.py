"""공개 네트워크 대신 임시 배포판과 격리한 설치 폴더를 쓴다."""
import asyncio
import hashlib
import io
import json
import os
import shutil
import sqlite3
import tarfile
from pathlib import Path

import pytest

from conftest import REPO_ROOT, _COPY_IGNORE
from scripts import package_release, update
from server import updates
from server.updates import UpdateError
from test_ws import end_shell, status_message, ws_connect


@pytest.fixture
def repo_copy(tmp_path):
    root = shutil.copytree(REPO_ROOT, tmp_path / "repo", ignore=_COPY_IGNORE)
    with (root / "server/updates.py").open("a") as module:
        module.write('\ndef latest_release(): return {"version": "999.0.0"}\n')
    return root


def test_check_requires_login_and_origin_and_counts_sessions(start_server):
    server = start_server()
    path = "/api/updates"
    check = path + "/check"
    assert server.client().get(path).status_code == 401
    assert server.client().post(check).status_code == 401
    token = server.login()
    c = server.client(cookies={"wterm_token": token})
    assert c.post(check, headers={"Origin": "https://other.invalid"}).status_code == 403
    assert c.get(path).json() == dict(current=updates.CURRENT, packaged=False, latest=None, available=False,
                                      shells=0, files=0, error=None)
    assert c.post("/api/updates/install").status_code == 404
    with ws_connect(server, "/ws/demo", token=token) as ws:
        status_message(ws)
        info = c.post(check).raise_for_status().json()
        assert info["available"] and info["latest"] == "999.0.0" and info["shells"] == 1
        assert c.get(path).json() == info
        end_shell(ws)


@pytest.mark.parametrize("bad", [{"draft": True}, {"prerelease": True}, {"tag_name": "v1.2"},
                                 {"tag_name": "v1.2.3/../other"}, {"assets": []}])
def test_release_validation(monkeypatch, bad):
    release = dict(draft=False, prerelease=False, tag_name="v2.10.0", assets=[{"name": "SHA256SUMS"}])
    monkeypatch.setattr(updates, "download", lambda *args: json.dumps(release).encode())
    assert updates.version(updates.latest_release()["version"]) > updates.version("2.9.0")
    release.update(bad)
    with pytest.raises(UpdateError):
        updates.latest_release()


def test_reject_non_release_addresses():
    for url in ("http://github.com/foo", "https://github.com.example.org/", "https://127.0.0.1/"):
        with pytest.raises(UpdateError):
            updates.download(url, 16)


def test_simultaneous_checks_share_result_and_cache_failure(monkeypatch):
    calls = []

    def latest():
        calls.append(1)
        if len(calls) == 1:
            return {"version": "1.0.0"}
        raise UpdateError("연결 실패")

    async def check():
        checker = updates.UpdateChecker()
        replies = await asyncio.gather(*(checker.check() for _ in range(5)))
        assert len(calls) == 1
        assert all(not r["available"] and not r["error"] for r in replies)
        checker._checked -= 3600
        assert (await checker.check(automatic=True))["latest"] == "1.0.0"
        assert len(calls) == 1
        assert (await checker.check())["error"] == "연결 실패"
        assert (await checker.check())["error"] == "연결 실패"
        assert len(calls) == 2

    monkeypatch.setattr(updates, "latest_release", latest)
    asyncio.run(check())


def package(tmp_path):
    package_release.build(tmp_path)
    files = {p.name: p.read_bytes() for p in tmp_path.iterdir()}
    release = {"version": package_release.version(),
               "assets": {name: "sha256:" + hashlib.sha256(data).hexdigest() for name, data in files.items()}}
    return release, files


@pytest.mark.parametrize("system", ["Linux", "Darwin"])
def test_two_release_formats_and_integrity(tmp_path, monkeypatch, system):
    release, files = package(tmp_path / "dist")

    def download(url, limit, timeout):
        assert url.startswith(updates.DOWNLOAD + "/v" + package_release.version() + "/")
        return files[Path(url).name]

    monkeypatch.setattr(updates, "download", download)
    folder, data = update.artifact(release, system)
    target = tmp_path / "unpacked"
    update.unpack(folder, data, target, release["version"])
    assert os.access(target / "update.sh", os.X_OK)
    assert update.inventory(target) >= set(package_release.COMMON)
    assert not (target / "projects.json").exists()
    files["SHA256SUMS"] = b"invalid"
    with pytest.raises(UpdateError, match="GitHub"):
        update.artifact(release, system)
    release["assets"]["SHA256SUMS"] = None
    with pytest.raises(UpdateError, match="SHA256SUMS"):
        update.artifact(release, system)
    with pytest.raises(UpdateError, match="버전"):
        update.unpack(folder, data, tmp_path / "mismatch", "999.0.0")


@pytest.mark.parametrize("name", ["../outside", "/outside", "projects.json", "data/connections.sqlite3",
                                  ".venv/bin/python", "static/../logs/path", "server/link.py"])
def test_archive_cannot_overwrite_local_files(tmp_path, name):
    archive = tmp_path / "bad.tar.gz"
    with tarfile.open(archive, mode="w:gz") as out:
        item = tarfile.TarInfo("wterm-1.0.0-linux/" + name)
        if name.endswith("link.py"):
            item.type = tarfile.SYMTYPE
            item.linkname = "../projects.json"
        out.addfile(item, io.BytesIO())
    with pytest.raises(UpdateError):
        update.unpack("wterm-1.0.0-linux", archive.read_bytes(), tmp_path / "dest", "1.0.0")
    assert not (tmp_path / "outside").exists()


@pytest.fixture
def installed(tmp_path, monkeypatch):
    root = tmp_path / "install"
    source = tmp_path / "source"
    backups = root / "data/updates"
    release, files = package(tmp_path / "dist")
    folder = f"wterm-{release['version']}-linux"
    update.unpack(folder, files[folder + ".tar.gz"], root, release["version"])
    shutil.copytree(root, source)
    backups.mkdir(parents=True)
    (root / "projects.json").write_text("{}")
    (root / "notes").write_text("keep")
    (root / ".venv/bin").mkdir(parents=True)
    (root / ".venv/bin/python").write_text("old")
    with sqlite3.connect(root / update.DB) as db:
        db.execute("CREATE TABLE marker(value)")
        db.execute("INSERT INTO marker VALUES ('intact')")
    (source / "VERSION").write_text("999.0.0")
    manifest = json.loads((source / update.MANIFEST).read_text())
    manifest["VERSION"] = hashlib.sha256(b"999.0.0").hexdigest()
    (source / update.MANIFEST).write_text(json.dumps(manifest))
    monkeypatch.setattr(update.shutil, "which", lambda _: "uv")
    return root, source, backups


def test_modified_install_and_cancel_never_stop_service(installed, monkeypatch):
    root, _, backups = installed
    monkeypatch.setattr(update, "running_pid", lambda _: 123)
    monkeypatch.setattr(update, "preflight_restart", lambda *_: None)
    monkeypatch.setattr(update, "stop", lambda *_: pytest.fail("unexpected stop"))
    monkeypatch.setattr("builtins.input", lambda _: "n")
    update.apply(*installed)
    (root / "server/config.py").write_text("custom")
    with pytest.raises(UpdateError, match="변경"):
        update.apply(*installed, yes=True)
    assert not list(backups.iterdir())


@pytest.mark.parametrize("damage", ["missing", "truncated", "config", "metadata", "invalid"])
def test_bad_backup_refused_before_stop(installed, monkeypatch, damage):
    root, _, backups = installed
    source = backups / "backup-old"
    source.mkdir()
    update.backup_files(root, source, update.inventory(root))
    shutil.copytree(root / ".venv", source / ".venv")
    if damage == "missing":
        (source / update.DB).unlink()
    elif damage == "truncated":
        (source / update.DB).write_bytes(b"")
    elif damage == "config":
        (source / "projects.json").write_text('{"host":"localhost"}')
    elif damage == "metadata":
        (source / update.BACKUP_MANIFEST).unlink()
    else:
        (source / update.BACKUP_MANIFEST).write_text("{}")
    monkeypatch.setattr(update, "running_pid", lambda _: 123)
    monkeypatch.setattr(update, "preflight_restart", lambda *_: None)
    monkeypatch.setattr(update, "stop", lambda *_: pytest.fail("unexpected stop"))
    before = (root / update.DB).read_bytes()
    with pytest.raises(UpdateError, match="백업"):
        update.apply(root, source, backups, rollback=True, yes=True)
    assert (root / update.DB).read_bytes() == before
    assert (root / "projects.json").read_text() == "{}"
    assert list(backups.iterdir()) == [source]


def test_backup_records_intentional_db_absence(installed):
    root, _, backups = installed
    (root / update.DB).unlink()
    update.backup_files(root, backups, update.inventory(root))
    assert json.loads((backups / update.BACKUP_MANIFEST).read_bytes())[update.DB] is None
    (root / update.DB).write_bytes(b"created by new version")
    update.restore_data(root, backups)
    assert not (root / update.DB).exists()


def test_restore_rechecks_backup_before_touching_current_data(installed):
    root, _, backups = installed
    update.backup_files(root, backups, update.inventory(root))
    (backups / update.DB).unlink()
    (root / "projects.json").write_text('{"port":9999}')
    wal = root / (update.DB + "-wal")
    wal.write_bytes(b"current")
    with pytest.raises(UpdateError, match="백업"):
        update.restore_data(root, backups)
    assert wal.read_bytes() == b"current"
    assert (root / "projects.json").read_text() == '{"port":9999}'


def test_recovery_after_record_before_venv_move(installed, monkeypatch):
    root, source, backups = installed
    backup = backups / "backup-old"
    backup.mkdir()
    update.backup_files(root, backup, update.inventory(root))
    update.record_pending(backup, source, set(), True)
    with pytest.raises(UpdateError, match="복구 기록"):
        update.recover(root, rollback="backup-other", yes=True)
    assert (backups / "pending").exists()
    calls = []
    monkeypatch.setattr(update, "preflight_restart", lambda *_: None)
    monkeypatch.setattr(update, "start", calls.append)
    update.recover(root, yes=True)
    assert calls == [root]
    assert not (backups / "pending").exists()
    assert (root / ".venv/bin/python").read_text() == "old"


def test_failed_recovery_can_retry_from_same_backup(installed, monkeypatch):
    root, _, backups = installed

    def fail_install(*args):
        raise OSError("install")

    def interrupted(*args):
        raise KeyboardInterrupt

    monkeypatch.setattr(update, "run", fail_install)
    with monkeypatch.context() as attempt:
        attempt.setattr(update, "restore_data", interrupted)
        with pytest.raises(UpdateError, match="자동 복구 실패"):
            update.apply(*installed, yes=True)
    assert (backups / "pending").exists()
    update.recover(root, yes=True)
    assert not (backups / "pending").exists()
    assert (root / "VERSION").read_text().strip() == updates.CURRENT
    assert (root / ".venv/bin/python").read_text() == "old"


@pytest.mark.parametrize("failure", ["install", "startup"])
def test_failed_update_rolls_back_code_venv_db_and_restart(installed, monkeypatch, failure):
    root, _, _ = installed
    pid = [100]
    starts = []
    monkeypatch.setattr(update, "running_pid", lambda _: pid[0])
    monkeypatch.setattr(update, "preflight_restart", lambda *_: None)
    monkeypatch.setattr(update, "stop", lambda *_: pid.__setitem__(0, None))

    def run(folder, *args):
        if args[0] == "./install.sh":
            (folder / ".venv").mkdir()
            (folder / "projects.json").write_text("changed")
            with sqlite3.connect(folder / update.DB) as db:
                db.execute("DROP TABLE marker")
            if failure == "install":
                raise OSError("install")

    def start(folder):
        assert pid[0] is None
        pid[0] = 200
        starts.append((folder / "VERSION").read_text().strip())
        if starts[-1] == "999.0.0":
            raise UpdateError("startup")

    monkeypatch.setattr(update, "run", run)
    monkeypatch.setattr(update, "start", start)
    with pytest.raises(UpdateError, match="이전 버전"):
        update.apply(*installed, yes=True)
    assert starts == (["999.0.0"] if failure == "startup" else []) + [updates.CURRENT]
    assert pid[0] == 200
    assert (root / "projects.json").read_text() == "{}"
    assert (root / ".venv/bin/python").read_text() == "old"
    assert (root / "notes").read_text() == "keep"
    assert update.inventory(root)
    with sqlite3.connect(root / update.DB) as db:
        assert db.execute("SELECT value FROM marker").fetchone()[0] == "intact"


def test_stopped_install_stays_stopped_and_preserves_unknown_files(installed, monkeypatch):
    root, source, backups = installed
    monkeypatch.setattr(update, "start", lambda *_: pytest.fail("unexpected start"))
    monkeypatch.setattr(update, "stop", lambda *_: pytest.fail("unexpected stop"))
    calls = []

    def run(folder, *args):
        calls.append(args[0])
        if args[0] == "./install.sh":
            (folder / ".venv").mkdir()

    monkeypatch.setattr(update, "run", run)
    update.apply(*installed, yes=True)
    assert calls == ["./install.sh", ".venv/bin/python"]
    assert update.inventory(root) == update.inventory(source)
    assert (root / "VERSION").read_text() == "999.0.0"
    assert (root / "notes").read_text() == "keep"
    backup, = backups.glob("backup-*")
    assert (backup / "VERSION").read_text().strip() == updates.CURRENT
    assert (backup / update.DB).is_file()
    assert (backup / ".venv/bin/python").read_text() == "old"
    with pytest.raises(UpdateError, match="버전"):
        update.apply(*installed, yes=True)


def test_backup_keeps_owned_files_and_rejects_symlinks(installed, tmp_path):
    root, _, _ = installed
    local = tmp_path / "local"
    local.write_text("keep")
    path = root / "server/main.py"
    path.unlink()
    path.symlink_to(local)
    with pytest.raises(UpdateError, match="일반 파일"):
        update.apply(*installed, yes=True)
    assert local.read_text() == "keep"
