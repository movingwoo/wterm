"""재기동 사이에 DB는 보존하되 다른 테스트나 운영 데이터는 사용하지 않는다."""
import asyncio
import json
import os
import shutil
import sqlite3
import subprocess
import time

import asyncssh
import pytest

from conftest import REPO_ROOT, _COPY_IGNORE
from server.config import Config, SSHOptions
from server.connections import Catalog, CatalogError
from test_sftp import loopback_ssh, rejected, response
from test_ws import end_shell, recv_until, send_line, status_message, ws_connect


@pytest.fixture
def repo_copy(tmp_path):
    return shutil.copytree(REPO_ROOT, tmp_path / "repo", ignore=_COPY_IGNORE)


def client(server):
    return server.client(cookies={"wterm_token": server.login()})


def snapshot(ws, test):
    for _ in range(12):
        message = response(ws)
        assert message["type"] == "projects"
        if test(message):
            return message
    pytest.fail("저장한 변경이 전파되지 않음")


def test_validation_and_atomic_save(start_server):
    server = start_server()
    anon = server.client()
    c = client(server)
    for route in ("/api/servers", "/api/connections"):
        assert anon.get(route).status_code == 401
        for method, path in (("POST", route), ("PUT", route + "/id"), ("DELETE", route + "/id")):
            assert anon.request(method, path).status_code == 401
            assert c.request(method, path, headers={"Origin": "https://other.invalid"}).status_code == 403
    assert c.post("/api/servers", content=b"x" * 16385).status_code == 413
    assert c.post("/api/connections", json=[]).status_code == 400
    target = {"name": "개발", "host": "dev"}
    for invalid in ({"host": "-oFoo"}, {"host": "user@dev"}, {"user": "x\ny"}, {"port": 0},
                    {"port": 65536}, {"port": True}, {"port": "22"}, {"identity": "../key"},
                    {"auth": "none"}, {"password": "never-retain"}, {"options": ["-v"]}):
        assert c.post("/api/servers", json=target | invalid).status_code == 400
    for invalid in ({"method": "ssh"}, {"method": "sftp"}, {"method": 1}, {"method": "custom"},
                    {"args": ["--help"]}, {"path": "../"}, {"start": "run"},
                    {"server": target}, {"path": "/invalid\x00"}, {"server_id": 6}):
        row = {"name": "로컬", "method": "shell"} | invalid
        assert c.post("/api/connections", json=row).status_code == 400
    assert c.get("/api/servers").json() == []
    assert c.get("/api/connections").json()["connections"] == []
    assert "never-retain" not in server.output()
    for method in ("claude", "codex"):
        row = {"name": "테스트", "method": method}
        assert c.post("/api/connections", json=row).status_code == 400
        assert c.post("/api/connections", json=dict(row, server=target)).status_code == 400
    assert c.get("/api/servers").json() == []
    row = {"name": "터미널", "method": "ssh", "server": dict(target, auth="password")}
    for start in ("attach", "resume", "continue"):
        assert c.post("/api/connections", json=dict(row, start=start)).status_code == 400
    assert c.get("/api/servers").json() == []
    saved = c.post("/api/connections", json=row).raise_for_status().json()
    assert "start" not in saved
    for method in ("claude", "codex"):
        invalid = {"name": "테스트", "method": method, "server_id": saved["server_id"]}
        assert c.put("/api/connections/" + saved["id"], json=invalid).status_code == 400
    assert len(c.get("/api/servers").json()) == 1


def test_shared_target_two_browsers_and_restart(start_server):
    server = start_server()
    c = client(server)
    with ws_connect(server, "/api/projects/ws", token=server.login()) as a, \
            ws_connect(server, "/api/projects/ws", token=server.login()) as b:
        for ws in (a, b):
            assert not response(ws)["connections"]
        row = {"name": "개발 터미널", "method": "ssh", "server": {"name": "개발", "host": "dev"}}
        saved = c.post("/api/connections", json=row).raise_for_status().json()
        key = saved["server_id"]
        assert c.get("/api/servers").json()[0]["auth"] == "auto"
        assert saved["id"] != key and saved["path"] == ""
        for ws in (a, b):
            assert snapshot(ws, lambda m: m["connections"])["connections"] == [dict(saved, live=False)]
        other = {"name": "개발 파일", "method": "sftp", "server_id": key}
        c.post("/api/connections", json=other).raise_for_status()
        assert c.delete("/api/servers/" + key).status_code == 409
        changed = {"name": "개발", "host": "new-host", "port": 2222, "user": "admin"}
        c.put("/api/servers/" + key, json=changed).raise_for_status()
        for ws in (a, b):
            msg = snapshot(ws, lambda m: m["servers"][0]["host"] == "new-host")
            assert [r["server_id"] for r in msg["connections"]] == [key, key]
    server.stop()
    restarted = start_server()
    c = client(restarted)
    after = c.get("/api/connections").json()
    assert after == {k: msg[k] for k in after}
    db = restarted.root / "data" / "connections.sqlite3"
    assert db.stat().st_mode & 0o077 == 0
    for item in after["connections"]:
        c.delete("/api/connections/" + item["id"]).raise_for_status()
    c.delete("/api/servers/" + key).raise_for_status()


def test_running_uses_original_settings(start_server, project_dir):
    server = start_server()
    c = client(server)
    token = c.cookies["wterm_token"]
    row = {"name": "셸", "method": "shell", "path": str(project_dir)}
    key = c.post("/api/connections", json=row).raise_for_status().json()["id"]
    path = "/api/connections/" + key
    url = f"/ws/{key}?agent=shell"
    with ws_connect(server, f"/ws/{key}?agent=codex", token=token) as ws:
        rejected(ws, 4400)
    with ws_connect(server, url, token=token) as ws:
        status_message(ws)
        send_line(ws, "export WT_NAME=original")
        assert c.delete(path).status_code == 409
        remote = dict(row, method="ssh", server={"name": "dev", "host": "host"})
        assert c.put(path, json=remote).status_code == 409
        changed = dict(row, path=str(project_dir.parent), name="이름 바꿈")
        assert c.put(path, json=changed).raise_for_status().json()["id"] == key
        assert c.get("/api/connections").json()["connections"][0]["settings_pending"]
    with ws_connect(server, url, token=token) as ws:
        assert "재접속" in status_message(ws)
        send_line(ws, 'echo "$WT_NAME/$PWD"')
        recv_until(ws, "original/" + str(project_dir))
        end_shell(ws)
    with ws_connect(server, url, token=token) as ws:
        status_message(ws)
        send_line(ws, 'echo "$PWD/new-target"')
        recv_until(ws, str(project_dir.parent) + "/new-target")
        assert "settings_pending" not in c.get("/api/connections").json()["connections"][0]
        end_shell(ws)
    c.delete(path).raise_for_status()
    with ws_connect(server, url, token=token) as ws:
        rejected(ws, 4404)


def test_saved_remote_and_file_tab(start_server):
    with loopback_ssh() as (data, cfg):
        server = start_server(**cfg)
        c = client(server)
        token = c.cookies["wterm_token"]
        port = int((data.parent / ".ssh/config").read_text().split("Port ")[1].split()[0])
        target = {"name": "별칭", "host": "wt-probe", "identity": "test", "port": port}
        key = c.post("/api/servers", json=target).raise_for_status().json()["id"]
        def save(method):
            row = {"server_id": key, "method": method, "name": method, "path": str(data)}
            return c.post("/api/connections", json=row).raise_for_status().json()["id"]
        ssh, sftp = save("ssh"), save("sftp")
        with ws_connect(server, f"/api/sftp/ws?project={ssh}", token=token) as ws:
            rejected(ws, 4404)
        with ws_connect(server, f"/ws/{ssh}?agent=shell", token=token) as ws:
            status_message(ws)
            send_line(ws, "touch visible && printf 'file-%s' ok")
            recv_until(ws, "file-ok")
            with ws_connect(server, f"/api/sftp/ws?project={sftp}", token=token) as files:
                assert "visible" in [e["name"] for e in response(files)["entries"]]
                assert c.delete("/api/connections/" + sftp).status_code == 409
                assert all(r["live"] for r in c.get("/api/connections").json()["connections"])
                c.put("/api/servers/" + key, json=dict(target, host="other")).raise_for_status()
                assert all(r["settings_pending"] for r in c.get("/api/connections").json()["connections"])
                files.send('{"type":"list"}')
                assert response(files)["type"] == "list"
            end_shell(ws)
        for _ in range(50):
            if not any(r["live"] for r in c.get("/api/connections").json()["connections"]):
                break
            time.sleep(.05)
        auth = dict(target, auth="password", identity="")
        c.put("/api/servers/" + key, json=auth).raise_for_status()
        with ws_connect(server, f"/api/sftp/ws?project={sftp}", token=token) as files:
            # 이 sshd는 공개키만 허용한다. 불필요한 비밀번호 요청도 실패다.
            assert rejected(files, 4411) == "auth"
        audit = (server.root / "logs/wterm-audit.log").read_text()
        assert "wt-probe" not in audit
        server.stop()


def test_local_shell_and_remote_tabs_are_independent(start_server):
    with loopback_ssh() as (data, cfg):
        server = start_server(**cfg)
        c = client(server)
        token = c.cookies["wterm_token"]
        local = c.post("/api/connections", json={
            "method": "shell", "name": "로컬", "path": str(data),
        }).raise_for_status().json()
        with ws_connect(server, "/ws/" + local["id"], token=token) as shell, \
                ws_connect(server, "/ws/demo", token=token) as ssh, \
                ws_connect(server, "/api/sftp/ws?project=demo", token=token) as files:
            status_message(shell)
            status_message(ssh)
            assert response(files)["type"] == "list"
            send_line(shell, "export WTERM_STATE=local")
            send_line(ssh, "export WTERM_STATE=remote")
            files.send(json.dumps({"type": "put", "name": "partial", "size": 10}))
            assert response(files)["type"] == "ready"
            files.send('{"type":"cancel"}')
            assert response(files)["type"] == "cancelled"
            for ws, target in [(shell, "local"), (ssh, "remote")]:
                send_line(ws, 'echo "TARGET=$WTERM_STATE"')
                recv_until(ws, "TARGET=" + target)
            end_shell(shell)
            send_line(ssh, 'echo "ACTIVE=$WTERM_STATE"')
            recv_until(ssh, "ACTIVE=remote")
            end_shell(ssh)
            files.send('{"type":"list"}')
            assert response(files)["entries"] == []
        server.stop()


def test_restored_catalog_validates_ssh_target(tmp_path):
    catalog = Catalog(tmp_path / "db", Config(), None)
    asyncio.run(catalog.load())
    with sqlite3.connect(catalog.path) as db:
        db.execute("INSERT INTO servers VALUES (?, 'dev', '-bad', NULL, '', 'key', '')", ("a" * 32,))
    with pytest.raises(CatalogError):
        asyncio.run(catalog.load())


@pytest.mark.parametrize("method", ["password", "auto"])
def test_sftp_password_is_requested_on_every_open(start_server, tmp_path, method):
    home = tmp_path / "home"
    ssh = home / ".ssh"
    ssh.mkdir(parents=True)
    data = tmp_path / "share"
    data.mkdir()
    (data / "파일").write_text("테스트")
    server = start_server(projects=[], env={"HOME": str(home), "SSH_AUTH_SOCK": None})
    secret = "ephemeral-test-field"

    class PasswordServer(asyncssh.SSHServer):
        def password_auth_supported(self):
            return True

        def validate_password(self, username, password):
            return username == "tester" and password == secret

    def exercise(port):
        c = client(server)
        target = {"name": "테스트", "user": "tester", "host": "127.0.0.1",
                  "port": port, "auth": method}
        row = {"name": "파일", "method": "sftp", "server": target}
        key = c.post("/api/connections", json=row).raise_for_status().json()["id"]
        with ws_connect(server, "/api/sftp/ws?project=" + key, token=c.cookies["wterm_token"]) as ws:
            assert response(ws) == {"type": "password"}
            ws.send("transient-test-input")
            assert rejected(ws, 4411) == "auth"
        for _ in range(2):
            with ws_connect(server, "/api/sftp/ws?project=" + key, token=c.cookies["wterm_token"]) as ws:
                assert response(ws) == {"type": "password"}
                ws.send(secret)
                assert [e["name"] for e in response(ws)["entries"]] == ["파일"]
        # SSH 설정이 단일 비밀번호 대화식 인증만 허용하는 경우와 둘 다 막는 경우.
        config = ssh / "config"
        config.write_text("Host 127.0.0.1\n    IdentityFile ~/.ssh/absent\n"
                          "    IdentitiesOnly yes\n    PasswordAuthentication no\n")
        with ws_connect(server, "/api/sftp/ws?project=" + key, token=c.cookies["wterm_token"]) as ws:
            assert response(ws) == {"type": "password"}
            ws.send(secret)
            assert response(ws)["type"] == "list"
        config.write_text(config.read_text() + "    KbdInteractiveAuthentication no\n")
        with ws_connect(server, "/api/sftp/ws?project=" + key, token=c.cookies["wterm_token"]) as ws:
            assert rejected(ws, 4411) == "auth"
        assert secret not in c.get("/api/connections").text

    async def check():
        host_key = asyncssh.generate_private_key("ssh-ed25519")
        async with await asyncssh.create_server(
            PasswordServer, "127.0.0.1", 0, server_host_keys=[host_key],
            sftp_factory=lambda chan: asyncssh.SFTPServer(chan, chroot=str(data)),
        ) as remote:
            port = remote.get_port()
            (ssh / "known_hosts").write_bytes(f"[127.0.0.1]:{port} ".encode() + host_key.export_public_key())
            await asyncio.to_thread(exercise, port)

    asyncio.run(check())
    server.stop()
    for value in (secret, "transient-test-input"):
        assert value not in server.output()
        assert value not in (server.root / "logs/wterm-audit.log").read_text()
        assert value.encode() not in (server.root / "data/connections.sqlite3").read_bytes()


def test_previous_db_upgrades_once_and_preserves_ids(tmp_path):
    path = tmp_path / "store"
    with sqlite3.connect(path) as db:
        db.executescript("""
            CREATE TABLE servers(id TEXT PRIMARY KEY, name TEXT UNIQUE, host TEXT, port INTEGER,
                user TEXT, auth TEXT CHECK (auth IN ('key', 'password')), identity TEXT);
            CREATE TABLE connections(id TEXT PRIMARY KEY, name TEXT UNIQUE, method TEXT,
                server_id TEXT REFERENCES servers(id), path TEXT, start TEXT);
        """)
        for prefix, auth, filename in [("a", "key", ""), ("b", "key", "test"), ("c", "password", "")]:
            db.execute("INSERT INTO servers VALUES(?,?,?,NULL,'',?,?)",
                       (prefix * 32, prefix, "dev", auth, filename))
        db.execute("INSERT INTO connections VALUES(?, 'old', 'ssh', ?, '', 'attach')",
                   ("d" * 32, "a" * 32))
    catalog = Catalog(path, Config(), None)
    asyncio.run(catalog.load())
    assert catalog.resolve("d" * 32).transport.auth == "auto"
    assert catalog.servers["b" * 32]["auth"] == "key"
    assert catalog.servers["c" * 32]["auth"] == "password"
    asyncio.run(catalog.change("servers", "a" * 32, dict(name="dev", host="dev", auth="key")))
    asyncio.run(catalog.load())
    assert catalog.resolve("d" * 32).transport.auth == "key"
    with pytest.raises(CatalogError, match="참조"):
        asyncio.run(catalog.change("servers", "a" * 32, None))


def test_v1_connections_keep_targets_when_upgraded(start_server, repo_copy, project_dir):
    path = repo_copy / "data" / "connections.sqlite3"
    path.parent.mkdir()
    target = "a" * 32
    rows = [
        ("1" * 32, "로컬 1", "claude", None, str(project_dir), "continue"),
        ("2" * 32, "로컬 2", "codex", None, "", "resume"),
        ("3" * 32, "원격 1", "codex", target, "~/code", "attach"),
        ("4" * 32, "원격 2", "claude", target, "/work", "resume"),
        ("5" * 32, "셸", "shell", None, "", "attach"),
        ("6" * 32, "터미널", "ssh", target, "", "attach"),
        ("7" * 32, "파일", "sftp", target, "/work", "attach"),
    ]
    with sqlite3.connect(path) as db:
        db.executescript("""
            CREATE TABLE servers(id TEXT PRIMARY KEY, name TEXT UNIQUE, host TEXT, port INTEGER,
                user TEXT, auth TEXT, identity TEXT);
            CREATE TABLE connections(id TEXT PRIMARY KEY, name TEXT UNIQUE, method TEXT,
                server_id TEXT REFERENCES servers(id), path TEXT, start TEXT NOT NULL);
            PRAGMA user_version=1;
        """)
        db.execute("INSERT INTO servers VALUES(?, 'dev', 'host', NULL, '', 'key', '')", (target,))
        db.executemany("INSERT INTO connections VALUES(?,?,?,?,?,?)", rows)

    expected = [
        dict(id=key, name=name, method=method, server_id=server, path=folder, live=False)
        for (key, name, _, server, folder, _), method in zip(
            rows, ["shell", "shell", "ssh", "ssh", "shell", "ssh", "sftp"], strict=True
        )
    ]
    for _ in range(2):
        server = start_server()
        c = client(server)
        catalog = c.get("/api/connections").json()
        assert catalog["connections"] == expected
        assert catalog["servers"][0]["auth"] == "key"
        token = c.cookies["wterm_token"]
        with ws_connect(server, "/api/projects/ws", token=token) as state:
            assert response(state)["connections"] == expected
        with ws_connect(server, "/ws/" + rows[0][0], token=token) as shell:
            assert "셸" in status_message(shell)
            send_line(shell, 'printf "DIR=%s" "$PWD"')
            recv_until(shell, "DIR=" + str(project_dir))
            end_shell(shell)
        server.stop()
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (2,)
        assert "start" not in {column[1] for column in db.execute("PRAGMA table_info(connections)")}
        assert not db.execute("PRAGMA foreign_key_check").fetchall()


def test_failed_upgrade_rolls_back_original_connections(tmp_path):
    path = tmp_path / "store"
    with sqlite3.connect(path) as db:
        db.executescript("""
            CREATE TABLE servers(id TEXT PRIMARY KEY, name TEXT, host TEXT);
            CREATE TABLE connections(id TEXT PRIMARY KEY, name TEXT UNIQUE, method TEXT,
                server_id TEXT REFERENCES servers(id), path TEXT, start TEXT NOT NULL);
            PRAGMA user_version=1;
        """)
        db.execute("INSERT INTO connections VALUES (?, 'old', 'codex', NULL, '../bad', 'resume')",
                   ("a" * 32,))
    with pytest.raises(CatalogError, match="시작 폴더"):
        asyncio.run(Catalog(path, Config(), None).load())
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (1,)
        assert db.execute("SELECT method, start FROM connections").fetchall() == [("codex", "resume")]


def test_interactive_ssh_auth_options():
    options = SSHOptions(None, "auto", "")
    assert "StrictHostKeyChecking=ask" in options.flags()
    assert "ForwardAgent=no" in options.flags()
    assert "PreferredAuthentications=publickey,password,keyboard-interactive" in options.flags()
    assert "BatchMode=no" in options.flags()
    assert "PreferredAuthentications=publickey" in SSHOptions(None, "key", "").flags()


def _saved_pair(c, data):
    target = c.post("/api/servers", json={"name": "dev", "host": "wt-probe"}).raise_for_status().json()
    assert target["auth"] == "auto"
    ids = []
    for method in ("ssh", "sftp"):
        row = {"server_id": target["id"], "method": method, "name": method, "path": str(data)}
        ids.append(c.post("/api/connections", json=row).raise_for_status().json()["id"])
    return f"/ws/{ids[0]}?agent=shell", "/api/sftp/ws?project=" + ids[1]


def test_sftp_first_use_consent_and_ssh_share(start_server):
    with loopback_ssh() as (data, cfg):
        ssh = data.parent / ".ssh"
        known = ssh / "known_hosts"
        original = known.read_text()
        known.unlink()
        server = start_server(**cfg)
        c = client(server)
        terminal, files = _saved_pair(c, data)
        token = c.cookies["wterm_token"]
        expected = asyncssh.read_public_key(ssh / "server.pub").get_fingerprint()
        for reply in ({"type": "cancel"}, {"type": "trust-host", "fingerprint": "wrong"}):
            with ws_connect(server, files, token=token) as ws:
                ask = response(ws)
                assert ask["type"] == "host-key" and ask["fingerprint"] == expected
                ws.send(json.dumps(reply))
                assert rejected(ws, 4411) == "cancelled"
            assert not known.exists()
        with ws_connect(server, files, token=token) as ws:
            assert response(ws)["type"] == "host-key"
            c.post("/api/logout").raise_for_status()
            rejected(ws, 4401)
        assert not known.exists()
        token = server.login()
        with ws_connect(server, files, token=token) as ws:
            ask = response(ws)
            assert ask["type"] == "host-key" and ask["algorithm"] == "ssh-ed25519"
            assert ask["host"] == "127.0.0.1" and str(ask["port"]) in original
            ws.send(json.dumps({"type": "trust-host", "fingerprint": expected}))
            assert response(ws)["type"] == "list"
        assert known.read_text().split() == original.split()[:3]
        assert known.stat().st_mode & 0o077 == 0
        with ws_connect(server, files, token=token) as ws:
            assert response(ws)["type"] == "list"
        with ws_connect(server, terminal, token=token) as ws:
            status_message(ws)
            send_line(ws, "printf 'confirmed-%s' yes")
            recv_until(ws, "confirmed-yes", timeout=6)
            end_shell(ws)
        server.stop()


def test_changed_key_never_approvable_even_during_confirmation(start_server):
    with loopback_ssh() as (data, cfg):
        ssh = data.parent / ".ssh"
        known = ssh / "known_hosts"
        original = known.read_text()
        changed = original.split()[0] + " " + (ssh / "other.pub").read_text()
        known.write_text("")
        server = start_server(**cfg)
        c = client(server)
        terminal, files = _saved_pair(c, data)
        token = c.cookies["wterm_token"]
        with ws_connect(server, files, token=token) as ws:
            pending = response(ws)
            known.write_text(changed)
            ws.send(json.dumps({"type": "trust-host", "fingerprint": pending["fingerprint"]}))
            assert rejected(ws, 4411) == "host-key"
        with ws_connect(server, files, token=token) as ws:
            assert rejected(ws, 4411) == "host-key"
        with ws_connect(server, terminal, token=token) as ws:
            status_message(ws)
            recv_until(ws, "REMOTE HOST IDENTIFICATION HAS CHANGED", timeout=6)
        assert known.read_text() == changed
        known.write_text("@revoked " + original)
        with ws_connect(server, files, token=token) as ws:
            assert rejected(ws, 4411) == "host-key"
        assert known.read_text() == "@revoked " + original
        server.stop()


def test_sftp_respects_custom_known_hosts(start_server):
    with loopback_ssh() as (data, cfg):
        ssh = data.parent / ".ssh"
        config = ssh / "config"
        config.write_text(config.read_text().replace("/known_hosts\"", "/custom_hosts\""))
        server = start_server(**cfg)
        c = client(server)
        _, files = _saved_pair(c, data)
        token = c.cookies["wterm_token"]
        with ws_connect(server, files, token=token) as ws:
            assert rejected(ws, 4411) == "host-custom"
        assert not (ssh / "custom_hosts").exists()
        (ssh / "known_hosts").rename(ssh / "custom_hosts")
        with ws_connect(server, files, token=token) as ws:
            assert response(ws)["type"] == "list"
        assert not (ssh / "known_hosts").exists()
        server.stop()


def test_ssh_first_use_and_sftp_agent_login(start_server):
    if not shutil.which("ssh-agent") or not shutil.which("ssh-add"):
        pytest.skip("ssh-agent와 ssh-add가 필요함")
    with loopback_ssh() as (data, cfg):
        ssh = data.parent / ".ssh"
        (ssh / "known_hosts").unlink()
        sock = str(ssh / "agent")
        cfg["env"]["SSH_AUTH_SOCK"] = sock
        with subprocess.Popen(["ssh-agent", "-D", "-a", sock], stdout=subprocess.DEVNULL) as agent:
            try:
                for _ in range(100):
                    if (ssh / "agent").exists():
                        break
                    time.sleep(.02)
                subprocess.run(["ssh-add", "-q", str(ssh / "test")],
                               env=dict(os.environ, SSH_AUTH_SOCK=sock), check=True)
                # 테스트 서버는 임시 에이전트로만 접속할 수 있다.
                (ssh / "test").unlink()
                config = ssh / "config"
                config.write_text(config.read_text().replace("IdentitiesOnly yes", "IdentitiesOnly no")
                                  .replace(f'IdentityFile "{ssh}/test"', 'IdentityFile none'))
                server = start_server(**cfg)
                c = client(server)
                terminal, files = _saved_pair(c, data)
                token = c.cookies["wterm_token"]
                with ws_connect(server, terminal, token=token) as ws:
                    status_message(ws)
                    prompt = recv_until(ws, "yes/no", timeout=6)
                    assert asyncssh.read_public_key(ssh / "server.pub").get_fingerprint() in prompt
                    send_line(ws, "yes")
                    recv_until(ws, "Permanently added", timeout=6)
                    send_line(ws, "printf 'agent-%s' ok")
                    recv_until(ws, "agent-ok", timeout=6)
                    end_shell(ws)
                with ws_connect(server, files, token=token) as ws:
                    assert response(ws)["type"] == "list"
                server.stop()
            finally:
                agent.terminate()
                agent.wait(5)
