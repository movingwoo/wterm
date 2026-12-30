"""Linux와 macOS 설치용 압축 파일과 SHA256SUMS를 생성한다."""
from __future__ import annotations

import gzip
import hashlib
import io
import json
import re
import stat
import tarfile
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parents[1]

# 실행 중인 설치에서도 만들 수 있으므로 디렉터리 전체를 수집하지 않는다.
COMMON = """
VERSION LICENSE THIRD_PARTY_NOTICES.md README.md CHANGELOG.md
install.sh start.sh stop.sh update.sh requirements.txt projects.example.json
scripts/setup_password.py scripts/update.py
docs/README.md docs/configuration.md docs/connections.md docs/operations.md
docs/reverse-proxy.md docs/security.md
server/__init__.py server/__main__.py server/audit.py server/auth.py server/config.py
server/connections.py server/host_keys.py server/main.py server/project_status.py
server/session.py server/sftp.py server/updates.py server/images.py server/image_files.py
static/index.html static/app.js static/style.css
static/modules/connection-editor.js static/modules/connection-order.js
static/modules/image-channel.js static/modules/image-link.js static/modules/image-viewer.js
static/modules/sftp-auth.js
static/modules/key-bar.js static/modules/project-sidebar.js
static/modules/pane-layout.js static/modules/pane-dock.js
static/modules/project-status.js static/modules/sftp.js static/modules/theme.js
static/modules/sftp-ui.js static/modules/sftp-list.js static/modules/sftp-transfer.js
static/modules/webkit-ime.js static/modules/terminal-copy.js static/modules/updates.js
static/vendor/addon-fit.js static/vendor/addon-search.js static/vendor/xterm.css static/vendor/xterm.js
""".split()


def read_source(name: str) -> bytes:
    path = ROOT / name
    if path.resolve() != path or not path.is_file():
        raise ValueError(f"배포할 일반 파일이 필요합니다. {name}")
    return path.read_bytes()


def version() -> str:
    value = read_source("VERSION").decode("ascii").strip()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value):
        raise ValueError("VERSION에 2.0.0 형식의 버전을 지정하세요.")
    return value


def write_linux(path: Path, folder: str, files: dict[str, bytes]) -> None:
    # 빌드 머신의 사용자명, 경로, 시각을 압축 파일에 넣지 않는다.
    with path.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w") as archive:
            for name, data in sorted(files.items()):
                entry = tarfile.TarInfo(f"{folder}/{name}")
                entry.size = len(data)
                entry.mode = 0o755 if name.endswith(".sh") else 0o644
                archive.addfile(entry, io.BytesIO(data))


def write_macos(path: Path, folder: str, files: dict[str, bytes]) -> None:
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in sorted(files.items()):
            entry = zipfile.ZipInfo(f"{folder}/{name}")
            entry.create_system = 3  # Unix 권한을 보존해야 압축 해제 직후 ./install.sh가 동작한다.
            mode = 0o755 if name.endswith(".sh") else 0o644
            entry.external_attr = (stat.S_IFREG | mode) << 16
            archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED)


def build(output: Path) -> None:
    release = version()
    files = {name: read_source(name) for name in COMMON}
    # 설치본에 포함하지 않는 개발 문서는 해당 버전의 저장소로 연결한다.
    base = f"https://github.com/movingwoo/wterm/blob/v{release}/docs/"
    for name in ("docs/README.md", "docs/operations.md"):
        for link in ("development.md", "release-checklist.md", "verification.md",
                     "ssh-sftp-experiment.md", "../AGENTS.md"):
            files[name] = files[name].replace(f"]({link}".encode(), f"]({urljoin(base, link)}".encode())

    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as staging:
        linux = f"wterm-{release}-linux"
        macos = f"wterm-{release}-macos"
        tar = Path(staging) / f"{linux}.tar.gz"
        zipped = Path(staging) / f"{macos}.zip"
        for path, folder, service, write in (
            (tar, linux, "scripts/install-systemd.sh", write_linux),
            (zipped, macos, "scripts/install-launchd.sh", write_macos),
        ):
            payload = {**files, service: read_source(service)}
            # 다음 업데이트가 배포 파일과 사용자가 추가한 파일을 구분할 수 있게 한다.
            payload["RELEASE.json"] = json.dumps(
                {name: hashlib.sha256(data).hexdigest() for name, data in payload.items()},
                sort_keys=True, indent=2,
            ).encode("ascii")
            write(path, folder, payload)
        sums = Path(staging) / "SHA256SUMS"
        sums.write_text("".join(
            f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"
            for path in (tar, zipped)
        ), encoding="ascii")
        for path in (tar, zipped, sums):
            path.replace(output / path.name)


if __name__ == "__main__":
    build(ROOT / "dist")
    print("dist/에 Linux·macOS 설치 파일과 SHA256SUMS를 만들었습니다.")
