"""설치 파일 구성과 실행 권한을 네트워크 없이 확인한다."""
import hashlib
import json
import re
import shutil
import stat
import tarfile
import zipfile
from pathlib import PurePosixPath

import pytest

from conftest import REPO_ROOT, _COPY_IGNORE
from scripts import package_release


@pytest.fixture
def checkout(tmp_path, monkeypatch):
    root = shutil.copytree(REPO_ROOT, tmp_path / "repo", ignore=_COPY_IGNORE)
    shutil.copyfile(REPO_ROOT / "projects.example.json", root / "projects.example.json")
    monkeypatch.setattr(package_release, "ROOT", root)
    return root


def test_release_files_and_checksums(checkout, tmp_path):
    version = package_release.version()
    runtime = {
        path.relative_to(checkout).as_posix()
        for folder in ("server", "static")
        for path in (checkout / folder).rglob("*")
        if path.suffix in {".py", ".js", ".css", ".html"}
    }
    for name in ("projects.json", ".env", "data/connections.sqlite3", "logs/wterm.out",
                 "server/local.py", "static/private.key", "scripts/local.sh"):
        path = checkout / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(b"private-test-data")

    output = tmp_path / "dist"
    package_release.build(output)
    linux = f"wterm-{version}-linux"
    macos = f"wterm-{version}-macos"
    tar = output / f"{linux}.tar.gz"
    zipped = output / f"{macos}.zip"
    sums = output / "SHA256SUMS"
    assert set(output.iterdir()) == {tar, zipped, sums}
    assert sums.read_text().splitlines() == [
        f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}" for path in (tar, zipped)
    ]

    def check(folder, service, entries):
        expected = {*package_release.COMMON, service, "RELEASE.json"}
        payload = {name.removeprefix(folder + "/"): data for name, _, data in entries}
        assert json.loads(payload.pop("RELEASE.json")) == {
            name: hashlib.sha256(data).hexdigest() for name, data in payload.items()
        }
        assert runtime <= expected
        assert {"LICENSE", "THIRD_PARTY_NOTICES.md", "install.sh", "start.sh", "stop.sh",
                "scripts/setup_password.py", "requirements.txt", "projects.example.json",
                "update.sh", "scripts/update.py", "server/updates.py"} <= expected
        assert sorted(name for name, _, _ in entries) == sorted(f"{folder}/{p}" for p in expected)
        for name, mode, data in entries:
            assert stat.S_IMODE(mode) == (0o755 if name.endswith(".sh") else 0o644)
            assert b"private-test-data" not in data
            if name.endswith(".md"):
                for link in re.findall(r"\]\(([^)#]+)", data.decode()):
                    if "://" not in link:
                        target = (output / PurePosixPath(name).parent / link).resolve()
                        assert target.relative_to(output / folder).as_posix() in expected

    with tarfile.open(tar) as archive:
        assert all(item.isfile() for item in archive.getmembers())
        check(linux, "scripts/install-systemd.sh", [
            (item.name, item.mode, archive.extractfile(item).read()) for item in archive.getmembers()
        ])
    with zipfile.ZipFile(zipped) as archive:
        assert all(stat.S_ISREG(item.external_attr >> 16) for item in archive.infolist())
        check(macos, "scripts/install-launchd.sh", [
            (item.filename, item.external_attr >> 16, archive.read(item)) for item in archive.infolist()
        ])


def test_release_rejects_symlink(checkout, tmp_path):
    path = checkout / "scripts/install-launchd.sh"
    path.unlink()
    path.symlink_to(checkout / "README.md")
    output = tmp_path / "dist"
    with pytest.raises(ValueError, match="install-launchd.sh"):
        package_release.build(output)
    assert not list(output.iterdir())
