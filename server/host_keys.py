"""파일 탭도 OpenSSH와 같은 호스트 키를 사용한다. 첫 승인만 브라우저에서 받는다."""
from __future__ import annotations

import fcntl
import os
import re
import stat
from dataclasses import dataclass
from pathlib import Path

import asyncssh


def host_files(options):
    """클라이언트 SSH 설정을 존중한다. 호스트 키 검증을 끈 설정은 거부한다."""
    if options.known_hosts is None:
        raise asyncssh.HostKeyNotVerifiable("Host checking disabled")
    user = options.config.get("UserKnownHostsFile", ["~/.ssh/known_hosts", "~/.ssh/known_hosts2"])
    system = options.config.get("GlobalKnownHostsFile", ["/etc/ssh/ssh_known_hosts", "/etc/ssh/ssh_known_hosts2"])
    return tuple(Path(path).expanduser() for path in [*user, *system])


def read_hosts(paths):
    hosts = asyncssh.import_known_hosts("")
    for path in paths:
        try:
            data = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            continue
        hosts.load(data)
    return hosts


@dataclass
class FirstHostKey(Exception):
    host: str
    addr: str
    port: int
    key: asyncssh.SSHKey
    paths: tuple[Path, ...]
    alias: bool

    def matches(self, hosts):
        return hosts.match(self.host, self.addr, self.port if self.port != 22 else None)

    def can_save(self):
        return (self.paths[0] == Path.home() / ".ssh" / "known_hosts"
                and re.fullmatch(r"[a-zA-Z0-9_.:-]+", self.host) is not None)

    def save(self):
        # 실제 SSH 교환에서 거부된 공개키만 기록한다. 브라우저로부터 경로나 키를 받지 않는다.
        if not self.can_save():
            raise OSError("Use the configured SSH known hosts file")
        path = self.paths[0]
        path.parent.mkdir(mode=0o700, exist_ok=True)
        fd = os.open(path, os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "a+b") as file:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise OSError("Invalid known hosts file")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # 사용자가 지문을 비교하는 사이 다른 탭에서 승인하거나 키가 변경될 수 있다.
            matches = self.matches(read_hosts(self.paths))
            if self.key in matches[0] and self.key not in matches[2]:
                return
            if any(matches):
                raise asyncssh.HostKeyNotVerifiable("Host key changed")
            name = self.host if self.alias or self.port == 22 else f"[{self.host}]:{self.port}"
            prefix = b""
            if file.seek(0, os.SEEK_END):
                file.seek(-1, os.SEEK_END)
                if file.read(1) != b"\n":
                    prefix = b"\n"
            file.write(prefix + name.encode("ascii") + b" " + self.key.export_public_key())


class CheckHost(asyncssh.SSHClient):
    """AsyncSSH가 신뢰하지 않은 키는 접속을 거부하고, 새 대상만 확인 후보로 남긴다."""

    def __init__(self, hosts, paths, alias):
        self.hosts = hosts
        self.paths = paths
        self.alias = alias
        self.first = None

    def validate_host_public_key(self, host, addr, port, key):
        candidate = FirstHostKey(host, addr, port, key, self.paths, self.alias)
        if not any(candidate.matches(self.hosts)):
            self.first = candidate
        return False
