"""W-Term 배포판 다운로드, 검증과 설치. 실행 중인 서버만 정상 중지하고 다시 시작한다."""
from __future__ import annotations

import argparse
import fcntl
import gzip
import hashlib
import http.client
import io
import json
import os
import plistlib
import re
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from contextlib import closing
from pathlib import Path

from server import updates
from server.config import parse_config
from server.updates import UpdateError

ROOT = Path(__file__).resolve().parents[1]
DB = "data/connections.sqlite3"
MANIFEST = "RELEASE.json"
BACKUP_MANIFEST = "BACKUP.json"
ROOT_FILES = {"VERSION", "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md", "CHANGELOG.md",
              "install.sh", "start.sh", "stop.sh", "update.sh", "requirements.txt",
              "projects.example.json"}
REQUIRED = {"VERSION", "start.sh", "stop.sh", "install.sh", "update.sh", "requirements.txt",
            "scripts/setup_password.py", "scripts/update.py", "server/__init__.py",
            "server/__main__.py", "server/main.py", "server/updates.py", "static/index.html"}
MAX_CONTENT = 64 * 1024 * 1024


def artifact(release, system):
    tag, assets = release["version"], release["assets"]
    updates.version(tag)
    if system not in ("Linux", "Darwin"):
        raise UpdateError("Linux 또는 macOS에서 실행하세요.")
    folder = f"wterm-{tag}-" + ("linux" if system == "Linux" else "macos")
    name = folder + (".tar.gz" if system == "Linux" else ".zip")

    def fetch(filename, limit):
        if filename not in assets:
            raise UpdateError("이 운영체제용 배포 파일이 없습니다.")
        data = updates.download(f"{updates.DOWNLOAD}/v{tag}/{filename}", limit, timeout=30)
        digest = assets[filename]
        if digest is not None and digest != "sha256:" + hashlib.sha256(data).hexdigest():
            raise UpdateError("GitHub 파일 해시가 일치하지 않습니다.")
        return data

    sums = fetch("SHA256SUMS", 16384).decode("ascii").splitlines()
    checksums = [line for line in sums if line.endswith("  " + name)]
    archive = fetch(name, 32 * 1024 * 1024)
    if checksums != [hashlib.sha256(archive).hexdigest() + "  " + name]:
        raise UpdateError("SHA256SUMS 검증에 실패했습니다.")
    return folder, archive


def allowed(name):
    return (isinstance(name, str) and (name in ROOT_FILES or bool(re.fullmatch(
        r"(?:scripts|server|docs|static)/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9._-]*", name))))


def checked_path(root, name):
    path = root / name
    if path.resolve() != path or (path.exists() and not path.is_file()):
        raise UpdateError("일반 파일만 교체할 수 있습니다.")
    return path


def inventory(root):
    if not (root / MANIFEST).is_file():
        raise UpdateError("배포 목록이 없습니다. 소스 설치는 Git으로, 기존 설치는 docs/operations.md에 따라 갱신하세요.")
    manifest = json.loads(checked_path(root, MANIFEST).read_bytes())
    if (not isinstance(manifest, dict) or not REQUIRED.issubset(manifest)
            or not all(map(allowed, manifest)) or len(manifest) != len({s.lower() for s in manifest})):
        raise UpdateError("배포 파일 목록을 확인하세요.")
    for name, digest in manifest.items():
        path = checked_path(root, name)
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise UpdateError(f"배포 파일이 변경되었거나 누락되었습니다. {name}")
    return set(manifest) | {MANIFEST}


def unpack(folder, archive, dest, version):
    # extractall을 사용하지 않는다. 운영 설정, 링크, 중복 경로와 압축 해제 크기를 검증한다.
    total = 0
    names = set()

    def write(name, size, source):
        nonlocal total
        total += size
        relative = name.removeprefix(folder + "/")
        if (relative == name or (relative != MANIFEST and not allowed(relative))
                or relative in names or len(names) >= 512 or size < 0 or total > MAX_CONTENT):
            raise UpdateError("배포 파일 경로나 크기가 잘못됐습니다.")
        names.add(relative)
        path = dest / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as out:
            if out.write(source.read(size + 1)) != size:
                raise UpdateError("배포 파일 길이가 잘못됐습니다.")
        path.chmod(0o755 if relative.endswith(".sh") else 0o644)

    if folder.endswith("-macos"):
        with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
            for entry in zipped.infolist():
                if not stat.S_ISREG(entry.external_attr >> 16) or entry.orig_filename != entry.filename:
                    raise UpdateError("일반 파일만 설치할 수 있습니다.")
                with zipped.open(entry) as source:
                    write(entry.filename, entry.file_size, source)
    else:
        with gzip.GzipFile(fileobj=io.BytesIO(archive)) as compressed:
            data = compressed.read(MAX_CONTENT + 1)
        if len(data) > MAX_CONTENT:
            raise UpdateError("압축 해제 크기가 너무 큽니다.")
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
            for entry in tar:
                if not entry.isreg() or entry.issparse():
                    raise UpdateError("일반 파일만 설치할 수 있습니다.")
                with tar.extractfile(entry) as source:
                    write(entry.name, entry.size, source)
    if inventory(dest) != names or (dest / "VERSION").read_text("ascii").strip() != version:
        raise UpdateError("배포 목록 또는 버전이 일치하지 않습니다.")


def running_pid(root):
    try:
        handle = checked_path(root, "logs/wterm.pid").open("r+")
    except FileNotFoundError:
        return None
    with handle:
        try:
            fcntl.lockf(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pid = int(handle.read(32))
            if pid <= 1:
                raise UpdateError("실행 중인 W-Term PID를 확인하세요.")
            os.kill(pid, 0)
            return pid
        # 재사용된 pid에 stop.sh가 신호를 보내지 않도록 잠금 없는 파일은 무시한다.
        return None


def preflight_restart(root, pid):
    parent = os.getppid()
    while parent > 1:
        if parent == pid:
            raise UpdateError("이 서버의 W-Term 세션 밖에서 실행하세요.")
        parent = int(subprocess.check_output(["ps", "-p", str(parent), "-o", "ppid="]))
    # start.sh와 같은 기준으로 감시자를 찾는다. 타 설치본을 시작하지 않는다.
    plist = Path("/Library/LaunchDaemons/com.wterm.server.plist")
    if plist.is_file():
        directory = plistlib.loads(plist.read_bytes())["WorkingDirectory"]
    elif shutil.which("systemctl") and subprocess.run(
        ["systemctl", "cat", "wterm.service"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    ).returncode == 0:
        directory = subprocess.check_output(
            ["systemctl", "show", "wterm.service", "--property=WorkingDirectory", "--value"], text=True
        ).strip()
    else:
        return
    if not directory or Path(directory).resolve() != root:
        raise UpdateError("서비스가 다른 W-Term 설치 경로를 사용합니다.")
    if subprocess.run(["sudo", "-n", "true"], stderr=subprocess.DEVNULL).returncode:
        raise UpdateError("서비스 재시작 권한이 필요합니다. sudo -v 실행 후 다시 시도하세요.")


def run(root, *args):
    subprocess.run(args, cwd=root, stdin=subprocess.DEVNULL, check=True)


def stop(root, pid):
    if running_pid(root) != pid:
        raise UpdateError("실행 중인 서버가 바뀌었습니다. 상태를 확인하세요.")
    run(root, "./stop.sh")
    if running_pid(root):
        raise UpdateError("서버가 다시 시작되었습니다. 서비스 상태를 확인하세요.")


def start(root):
    run(root, "./start.sh")
    # pid는 리슨 전에 생긴다. TCP 또는 UDS에서 실제 홈페이지 응답을 기다린다.
    config = parse_config(json.loads((root / "projects.json").read_bytes()))
    until = time.monotonic() + 15
    while running_pid(root) and time.monotonic() < until:
        try:
            if config.uds:
                sock = socket.socket(socket.AF_UNIX)
                sock.settimeout(1)
                with sock:
                    sock.connect(str(root / config.uds))
                    if healthy(sock):
                        return
            else:
                with socket.create_connection((config.host, config.port), timeout=1) as sock:
                    if healthy(sock):
                        return
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.2)
    raise UpdateError("재시작한 서버가 응답하지 않습니다.")


def healthy(sock):
    sock.sendall(b"GET / HTTP/1.0\r\nHost: localhost\r\n\r\n")
    with http.client.HTTPResponse(sock) as response:
        response.begin()
        return response.status == 200 and b"W-Term" in response.read(4096)


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def verify_backup(backup):
    """DB가 원래 없었던 경우와 백업 도중 또는 이후에 유실된 경우를 구분한다."""
    try:
        expected = json.loads(checked_path(backup, BACKUP_MANIFEST).read_bytes())
        if not isinstance(expected, dict) or expected.keys() != {MANIFEST, "projects.json", DB}:
            raise ValueError
        for name, digest in expected.items():
            path = checked_path(backup, name)
            if name == DB and digest is None:
                if path.exists():
                    raise ValueError
            elif not path.is_file() or file_digest(path) != digest:
                raise ValueError
    except (OSError, ValueError, RecursionError) as exc:
        raise UpdateError("백업 파일이 누락되거나 변경되었습니다. 복구를 중단합니다.") from exc
    return expected[DB] is not None


def backup_files(root, backup, files):
    for name in sorted(files | {"projects.json"}):
        path = backup / name
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(checked_path(root, name), path)
    db = checked_path(root, DB)
    has_db = db.exists()
    if has_db:
        (backup / DB).parent.mkdir(mode=0o700)
        with closing(sqlite3.connect(db)) as source, closing(sqlite3.connect(backup / DB)) as dest:
            source.backup(dest)
            if dest.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise UpdateError("연결 DB 백업 검증에 실패했습니다.")
        (backup / DB).chmod(0o600)
    metadata = {MANIFEST: file_digest(backup / MANIFEST),
                "projects.json": file_digest(backup / "projects.json"),
                DB: file_digest(backup / DB) if has_db else None}
    (backup / BACKUP_MANIFEST).write_text(json.dumps(metadata), encoding="ascii")
    inventory(backup)
    verify_backup(backup)


def replace_file(source, target):
    # 실행 파일을 덮어 쓰는 도중 중단돼도 대상에는 온전한 파일 하나가 남는다.
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as staging:
        temp = Path(staging.name)
    try:
        shutil.copy2(source, temp)
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)


def replace_files(root, source, old, new):
    # 목록 밖의 로컬 파일은 보존하고 새 버전에서 없어진 배포 파일만 지운다.
    for name in old - new:
        checked_path(root, name).unlink(missing_ok=True)
    for name in sorted(new):
        path = checked_path(root, name)
        path.parent.mkdir(parents=True, exist_ok=True)
        replace_file(source / name, path)


def restore_data(root, backup):
    has_db = verify_backup(backup)
    config = checked_path(root, "projects.json")
    if not config.exists() or config.read_bytes() != (backup / "projects.json").read_bytes():
        replace_file(backup / "projects.json", config)
    for suffix in ("-wal", "-shm", "-journal"):
        checked_path(root, DB + suffix).unlink(missing_ok=True)
    db = checked_path(root, DB)
    if has_db:
        replace_file(backup / DB, db)
    else:
        db.unlink(missing_ok=True)


def apply(root, source, backups, *, rollback=False, yes=False):
    old = inventory(root)
    new = inventory(source)
    current = (root / "VERSION").read_text("ascii").strip()
    target = (source / "VERSION").read_text("ascii").strip()
    if current != updates.CURRENT or (not rollback and updates.version(target) <= updates.version(current)):
        raise UpdateError("설치 버전이 바뀌었거나 새 버전이 아닙니다. 다시 확인하세요.")
    print(f"교체할 버전 v{target}")
    for name in new - old:
        if checked_path(root, name).exists():
            raise UpdateError(f"같은 이름의 로컬 파일이 있습니다. {name}")
    if not checked_path(root, "projects.json").is_file() or (root / ".venv").is_symlink():
        raise UpdateError("설치 폴더의 projects.json과 가상환경을 확인하세요.")
    if rollback:
        verify_backup(source)
        if not (source / ".venv/bin/python").is_file():
            raise UpdateError("복구할 가상환경이 없습니다.")
        print("백업 시점 이후 변경한 설정과 저장한 연결도 백업 시점으로 돌아갑니다.")
    elif not (shutil.which("uv") or (Path.home() / ".local/bin/uv").is_file()):
        raise UpdateError("먼저 uv를 설치하세요.")
    pid = running_pid(root)
    if pid:
        preflight_restart(root, pid)
        print("서버를 재시작하면 모든 기기에서 로그인, 셸, 파일 전송이 종료됩니다.")
    else:
        print("현재 서버가 중지되어 있어 작업 후에도 시작하지 않습니다.")
    if not yes and input("백업 후 교체할까요? [y/N] ").strip().lower() not in ("y", "yes"):
        print("취소했습니다.")
        return
    if (inventory(root) != old or running_pid(root) != pid
            or (root / "VERSION").read_text("ascii").strip() != current):
        raise UpdateError("설치 상태가 바뀌었습니다. 다시 확인하세요.")
    if rollback:
        verify_backup(source)
    backup = Path(tempfile.mkdtemp(prefix="backup-", dir=backups))
    print(f"백업 경로 {backup}")
    try:
        if pid:
            stop(root, pid)
        backup_files(root, backup, old)
        if running_pid(root):
            raise UpdateError("다른 서버가 시작되어 설치를 중지합니다.")
        (root / ".venv").rename(backup / ".venv")
        replace_files(root, source, old, new)
        if rollback:
            restore_data(root, source)
            shutil.copytree(source / ".venv", root / ".venv", symlinks=True)
        else:
            run(root, "./install.sh")
        # 서버를 중지해 둔 설치도 설정과 연결 DB 마이그레이션을 같은 코드로 검사한다.
        run(root, ".venv/bin/python", "-c",
            "import asyncio; from server.main import catalog; asyncio.run(catalog.load())")
        if pid:
            start(root)
    except (Exception, KeyboardInterrupt) as exc:
        print("교체에 실패했습니다. 이전 설치를 복구합니다.", file=sys.stderr)
        try:
            if (backup / ".venv").exists():
                active = running_pid(root)
                if active:
                    stop(root, active)
                if (root / ".venv").exists():
                    (root / ".venv").rename(backup / "failed-venv")
                (backup / ".venv").rename(root / ".venv")
                replace_files(root, backup, new, old)
                restore_data(root, backup)
            if pid and not running_pid(root):
                start(root)
        except (Exception, KeyboardInterrupt) as recovery:
            raise UpdateError(f"자동 복구 실패. 서비스 상태와 백업을 확인하세요. {backup}") from recovery
        raise UpdateError("교체 실패. 이전 버전과 실행 상태를 유지했습니다.") from exc
    print(f"완료했습니다. 이전 버전 복구 명령은 ./update.sh --rollback {backup.name} 입니다.")


def main():
    parser = argparse.ArgumentParser(description="W-Term 정식 배포판 확인과 설치")
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument("--check", action="store_true", help="버전만 확인")
    operation.add_argument("--rollback", metavar="backup-NAME", help="지정한 백업으로 복구")
    parser.add_argument("--yes", action="store_true", help="서버 중지와 파일 교체 동의")
    args = parser.parse_args()
    if os.geteuid() == 0:
        raise UpdateError("일반 사용자로 실행하세요.")
    print(f"현재 v{updates.CURRENT}")
    if not args.rollback:
        release = updates.latest_release()
        latest = release["version"]
        print(f"최신 정식판 v{latest}")
        if updates.version(latest) <= updates.version(updates.CURRENT):
            print("새 업데이트가 없습니다.")
            return
        if args.check:
            print("업데이트할 수 있습니다.")
            return
    inventory(ROOT)
    backups = ROOT / "data/updates"
    if backups.resolve() != backups or (ROOT / ".git").exists():
        raise UpdateError("배포판을 설치한 폴더에서 실행하세요.")
    backups.mkdir(mode=0o700, parents=True, exist_ok=True)
    with checked_path(backups, "update.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise UpdateError("다른 업데이트가 진행 중입니다.") from None
        if args.rollback:
            if not re.fullmatch(r"backup-[a-z0-9_]+", args.rollback):
                raise UpdateError("백업 폴더 이름을 확인하세요.")
            source = backups / args.rollback
            if source.resolve() != source:
                raise UpdateError("백업 폴더를 확인하세요.")
            apply(ROOT, source, backups, rollback=True, yes=args.yes)
        else:
            folder, data = artifact(release, os.uname().sysname)
            with tempfile.TemporaryDirectory(dir=backups) as staging:
                unpack(folder, data, Path(staging), latest)
                apply(ROOT, Path(staging), backups, yes=args.yes)


if __name__ == "__main__":
    try:
        main()
    except UpdateError as error:
        sys.exit(str(error))
    except (OSError, ValueError, EOFError, tarfile.TarError, zipfile.BadZipFile, sqlite3.Error,
            subprocess.SubprocessError, KeyboardInterrupt):
        sys.exit("업데이트에 실패했습니다. 배포 파일과 설치 환경을 확인하세요.")
