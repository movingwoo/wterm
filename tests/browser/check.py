"""명시적으로 실행하는 브라우저 회귀 검사. 운영 서버에는 연결하지 않는다."""
import asyncio
import os
from pathlib import Path
import shutil
import subprocess
import sys

import asyncssh
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from conftest import PASSWORD, REPO_ROOT, _COPY_IGNORE
from test_sftp import loopback_ssh


@pytest.fixture
def repo_copy(tmp_path):
    return shutil.copytree(REPO_ROOT, tmp_path / "repo", ignore=_COPY_IGNORE)


class PasswordServer(asyncssh.SSHServer):
    key_seen = False

    def public_key_auth_supported(self):
        return True

    def validate_public_key(self, username, key):
        self.key_seen = True
        return False

    def password_auth_supported(self):
        return True

    def validate_password(self, username, password):
        # 자동 모드에서 사용 가능한 키를 먼저 시도한 세션만 통과시킨다.
        return self.key_seen and username == "tester" and password == "browser-test-password"


async def password_shell(process):
    process.stdout.write("SHELL-READY\n")
    process.stdout.write("\x1b]8;;file:///preview.png\x1b\\Preview\x1b]8;;\x1b\\\n")
    await process.stdin.readline()
    process.exit(0)


async def with_password_server(data, run_browser):
    key = asyncssh.generate_private_key("ssh-ed25519")
    ssh = data.parent / ".ssh"
    async with await asyncssh.create_server(
        PasswordServer, "127.0.0.1", 0, server_host_keys=[key],
        sftp_factory=lambda chan: asyncssh.SFTPServer(chan, chroot=str(data)),
        process_factory=password_shell,
    ) as remote:
        with (ssh / "config").open("a") as config:
            config.write(f"""
Host wt-password
    HostName 127.0.0.1
    Port {remote.get_port()}
    UserKnownHostsFile "{ssh}/known_hosts"
    IdentitiesOnly yes
    IdentityFile "{ssh}/missing"
    IdentityFile "{ssh}/other"
""")
        await asyncio.to_thread(run_browser, key.get_fingerprint())


@pytest.mark.parametrize("suite", sorted(path.stem for path in Path(__file__).parent.glob("*.cjs")))
def test_browser(suite, start_server, repo_copy):
    if suite == "updates":
        with (repo_copy / "server/updates.py").open("a") as module:
            module.write('\ndef latest_release(): return {"version": "999.0.0"}\n')
    if suite == "expiry":
        auth = repo_copy / "server/auth.py"
        auth.write_text(auth.read_text().replace(
            "AUTH_TOKEN_TTL = 30 * 24 * 3600", "AUTH_TOKEN_TTL = 8"
        ).replace("AUTH_RECHECK_INTERVAL = 30.0", "AUTH_RECHECK_INTERVAL = 0.1"))
    with loopback_ssh() as (data, cfg):
        (data / "새 폴더").mkdir()
        cfg["projects"].append({"name": "local", "path": str(data)})
        if suite == "panes":
            cfg["projects"].append({"name": "logs", "path": str(data)})
        if suite == "session-sync":
            cfg["idle_seconds"] = 5
        server = start_server(**cfg)

        def run_browser(fingerprint=""):
            subprocess.run(
                ["node", Path(__file__).with_name(suite + ".cjs")],
                env=dict(os.environ, TEST_BASE=server.base_url, TEST_PWD=PASSWORD, TEST_DIR=str(data),
                         TEST_FINGERPRINT=fingerprint),
                timeout=120, check=True,
            )

        try:
            if suite == "connections":
                asyncio.run(with_password_server(data, run_browser))
            else:
                run_browser()
        finally:
            server.stop()
