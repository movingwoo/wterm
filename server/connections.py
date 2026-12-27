"""단일 사용자의 서버와 연결. 디스크 접근은 작업 스레드에 한정한다."""
from __future__ import annotations

import asyncio
import ipaddress
import os
import re
import sqlite3
import uuid
from contextlib import closing
from pathlib import Path

from anyio import to_thread

from .config import Project, SSHOptions

SERVER_SCHEMA = """
CREATE TABLE {table} (
    id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, host TEXT NOT NULL,
    port INTEGER CHECK (port BETWEEN 1 AND 65535), user TEXT NOT NULL,
    auth TEXT NOT NULL CHECK (auth IN ('auto','key','password')), identity TEXT NOT NULL
);
"""
CONNECTION_SCHEMA = """
CREATE TABLE connections (
    id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, method TEXT NOT NULL,
    server_id TEXT REFERENCES servers(id) ON DELETE RESTRICT,
    path TEXT NOT NULL
);
"""
METHODS = ("ssh", "sftp", "shell")


class CatalogError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _prepare_schema(db):
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version > 2:
        raise CatalogError("이 버전에서 지원하지 않는 연결 DB입니다.")
    if version == 2:
        return

    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if version == 0:
        # SQLite의 CHECK 제약은 테이블을 재생성해야 바뀐다. 키 파일을 지정하지 않은
        # 구버전 기본값만 한 번 옮기고, 이후에 선택한 키 전용 설정은 재시작해도 보존한다.
        if "servers" in tables:
            db.execute(SERVER_SCHEMA.format(table="servers_new"))
            db.execute("""
                INSERT INTO servers_new (id, name, host, port, user, auth, identity)
                SELECT id, name, host, port, user,
                    CASE WHEN auth='key' AND identity='' THEN 'auto' ELSE auth END, identity
                FROM servers
            """)
            db.execute("DROP TABLE servers")
            db.execute("ALTER TABLE servers_new RENAME TO servers")
        else:
            db.execute(SERVER_SCHEMA.format(table="servers"))

    # 예전 연결은 ID·대상·폴더를 유지한다. 서버가 지정된 연결을 로컬에서
    # 열지 않도록 서버 참조 유무로 구분하고 대화 시작 옵션만 버린다.
    if "connections" in tables:
        db.execute("ALTER TABLE connections RENAME TO connections_old")
    db.execute(CONNECTION_SCHEMA)
    if "connections" in tables:
        db.execute("""
            INSERT INTO connections (id, name, method, server_id, path)
            SELECT id, name,
                CASE WHEN method IN ('claude', 'codex')
                     THEN CASE WHEN server_id IS NULL THEN 'shell' ELSE 'ssh' END
                     ELSE method END,
                server_id, path
            FROM connections_old
        """)
        db.execute("DROP TABLE connections_old")
    db.execute("PRAGMA user_version=2")


def _text(value, size=80, *, required=False):
    if (not isinstance(value, str) or len(value) > size
            or any(not char.isprintable() for char in value) or (required and not value.strip())):
        raise CatalogError("필수 입력값과 길이를 확인하세요.")
    return value.strip()


def _server(data, *, check_files=True):
    if not isinstance(data, dict) or data.keys() - {"name", "host", "port", "user", "auth", "identity"}:
        raise CatalogError("서버 설정을 확인하세요.")
    name = _text(data.get("name"), required=True)
    host = _text(data.get("host"), 253, required=True)
    user = _text(data.get("user", ""), 64)
    port = data.get("port")
    identity = _text(data.get("identity", ""), 128)
    auth = data.get("auth", "key" if identity else "auto")
    if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", host):
        try:
            if "%" in host:
                raise ValueError
            ipaddress.IPv6Address(host)
        except ValueError:
            raise CatalogError("호스트에는 IP 주소나 SSH 별칭을 입력하세요.") from None
    if user and not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", user):
        raise CatalogError("SSH 사용자 이름을 확인하세요.")
    if port is not None and (type(port) is not int or not 1 <= port <= 65535):
        raise CatalogError("포트는 1~65535 사이의 정수여야 합니다.")
    if auth not in ("auto", "key", "password") or (auth != "key" and identity):
        raise CatalogError("인증 방식을 확인하세요.")
    if identity:
        if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", identity):
            raise CatalogError("SSH 키는 파일 이름만 지정하세요.")
        key = Path.home() / ".ssh" / identity
        if check_files and (key.is_symlink() or not key.is_file()):
            raise CatalogError("W-Term 서버의 SSH 키 파일을 확인하세요.")
    return dict(name=name, host=host, user=user, port=port, auth=auth, identity=identity)


def _valid_id(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value) is not None


def _connection(data, *, check_files=True):
    if data.keys() - {"name", "method", "path", "server_id"}:
        raise CatalogError("연결 설정을 확인하세요.")
    name = _text(data.get("name"), required=True)
    method = data.get("method")
    server_id = data.get("server_id")
    path = _text(data.get("path", ""), 2048)
    if method not in METHODS or (server_id is not None and not _valid_id(server_id)):
        raise CatalogError("접속 방식을 확인하세요.")
    if (method in ("ssh", "sftp") and not server_id) or (method == "shell" and server_id is not None):
        raise CatalogError("접속 방식에 맞는 서버를 선택하세요.")
    if path in ("~", "~/"):
        path = ""
    if path and (not path.startswith(("/", "~/")) or path.startswith("~//")):
        raise CatalogError("시작 폴더는 / 또는 ~/ 로 시작해야 합니다.")
    if check_files and not server_id and path and not Path(path).expanduser().is_dir():
        raise CatalogError("로컬 시작 폴더를 확인하세요.")
    return dict(name=name, method=method, server_id=server_id, path=path)


def agent_for(row):
    return "shell" if row["method"] == "ssh" else row["method"]


class Catalog:
    def __init__(self, path: Path, config, manager):
        self.path = path
        self.config = config
        self.manager = manager
        self.servers = {}
        self.connections = {}
        self.file_tabs = {}
        self._writes = asyncio.Lock()

    def _db(self):
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def _load(self):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)
        # 이 연결에서만 테이블 재생성을 허용한다. 참조와 설정값 검증까지 성공해야
        # 스키마 변경을 커밋한다. 이후 저장 요청은 외래 키를 켠 별도 연결을 쓴다.
        with closing(self._db()) as db, db:
            db.execute("PRAGMA foreign_keys=OFF")
            db.execute("BEGIN IMMEDIATE")
            _prepare_schema(db)
            # 순서를 저장하지 않은 기존 DB와 새 연결은 추가된 순서대로 뒤에 붙는다.
            db.execute("""
                CREATE TABLE IF NOT EXISTS connection_order (
                    id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL UNIQUE
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS shell_counters (
                    id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
                    last_number INTEGER NOT NULL CHECK (
                        typeof(last_number) = 'integer' AND last_number BETWEEN 2 AND 999999999
                    )
                )
            """)
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise CatalogError("저장한 연결의 서버 참조가 잘못됐습니다.")
            # DB를 복원한 경우에도 SSH의 인자가 되는 값은 같은 검증을 거친다.
            # 디스크가 아직 마운트되지 않았더라도 다른 연결은 사용할 수 있어야 한다.
            def read(query, validate):
                rows = {}
                for raw in db.execute(query):
                    values = dict(raw)
                    key = values.pop("id")
                    if not _valid_id(key):
                        raise CatalogError("저장한 항목의 ID를 확인하세요.")
                    rows[key] = dict(validate(values, check_files=False), id=key)
                return rows

            servers = read("SELECT * FROM servers", _server)
            connections = read("""
                SELECT c.* FROM connections c LEFT JOIN connection_order o ON c.id=o.id
                ORDER BY o.position IS NULL, o.position, c.rowid
            """, _connection)
            if any(self.config.find_project(key) for key in connections):
                raise CatalogError("기존 프로젝트 이름과 저장한 연결 ID가 중복됩니다.")
            return servers, connections

    async def load(self):
        self.servers, self.connections = await to_thread.run_sync(self._load)

    def resolve(self, key):
        row = self.connections.get(key)
        if not row:
            return self.config.find_project(key)
        path = row["path"]
        if not row["server_id"]:
            return Project(key, str(Path(path or "~").expanduser()))
        server = self.servers[row["server_id"]]
        host = server["host"]
        if server["user"]:
            host = server["user"] + "@" + host
        return Project(key, path.removeprefix("~/") or ".", ssh=host, transport=SSHOptions(
            server["port"], server["auth"], server["identity"],
        ))

    def allows(self, key, agent):
        row = self.connections.get(key)
        return row is None or agent_for(row) == agent

    def session_target(self, key: str, value: str | None) -> tuple[int | None, str | None]:
        """번호를 생략하면 기본 셸, 새 탭 요청이면 이 연결에서 쓰지 않은 번호다.

        이 함수는 기본 셸과 기존 번호만 해석한다. 새 번호는 reserve_shell에서 별도로 발급한다.
        ID로 찾은 셸은 키 잠금 안에서 같은 ID인지 다시 확인한다. 이미 끝난 ID에는
        번호를 반환하지 않는다. 구버전의 숫자 주소는 기존 발급 번호로만 해석한다.
        """
        if value is None or value == "1":
            return 1, None
        if key in self.connections:
            if _valid_id(value):
                shells = self.manager.live_shells().get(key, {})
                number = next((n for n, shell in shells.items() if shell.session_id == value), None)
                return number, value
            if re.fullmatch(r"[1-9][0-9]{0,8}", value):
                return int(value), None
        raise CatalogError("잘못된 세션 ID입니다.")

    def _reserve_number(self, key):
        # 기기마다 별도로 번호를 고르면 동시에 연 두 탭이 서로를 끊을 수 있다.
        # 늦게 도착한 종료 요청이 새 셸을 끊지 않도록 번호는 재사용하지 않는다.
        # 기동 전 커밋해 서버가 비정상 종료돼도 과거 주소가 다른 셸에 붙지 않게 한다.
        with closing(self._db()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT last_number FROM shell_counters WHERE id=?", (key,)).fetchone()
            number = row[0] + 1 if row else 2
            if number > 999999999:
                raise CatalogError("추가 셸에 배정할 번호가 없습니다.")
            db.execute("INSERT OR REPLACE INTO shell_counters(id, last_number) VALUES (?, ?)",
                       (key, number))
            return number

    async def reserve_shell(self, key):
        async with self._writes:
            row = self.connections.get(key)
            if row is None or agent_for(row) != "shell":
                raise CatalogError("저장한 터미널 연결에서만 새 셸을 열 수 있습니다.")
            return await to_thread.run_sync(self._reserve_number, key)

    def transition(self, key, agent):
        # 셸별 잠금은 긴 종료 작업도 포함한다. 연결 편집과는 설정 재확인 및
        # 기동만 직렬화해 다른 셸의 종료나 replay 전송을 기다리지 않는다.
        return self.manager.transition(key + ("#sftp" if agent == "sftp" else "#shells"))

    def _running(self, row, shells):
        if row["method"] == "sftp":
            return self.file_tabs.get(row["id"], {}).values()
        return [
            Project(row["id"], session.cwd, ssh=session.ssh, transport=session.transport)
            for session in shells.values()
        ]

    def _status(self, row, shells):
        running = self._running(row, shells)
        result = dict(row, live=bool(running))
        if shells:
            result["sessions"] = sorted(shells)
            result["shells"] = [
                shell.shell_info() for shell in sorted(shells.values(), key=lambda s: s.display_number)
            ]
        if running:
            current = self.resolve(row["id"])
            if any(project != current for project in running):
                result["settings_pending"] = True
        return result

    def snapshot(self):
        shells = self.manager.live_shells()
        return {
            "servers": list(self.servers.values()),
            "connections": [
                self._status(row, shells.get(row["id"], {})) for row in self.connections.values()
            ],
        }

    @staticmethod
    def _store(db, table, key, values):
        # table과 열 이름은 아래 두 검증 함수에서 만든 상수만 허용한다.
        if key:
            fields = ", ".join(f"{col}=?" for col in values)
            db.execute(f"UPDATE {table} SET {fields} WHERE id=?", (*values.values(), key))
        else:
            key = uuid.uuid4().hex
            fields = ", ".join(values)
            slots = ", ".join("?" for _ in values)
            db.execute(f"INSERT INTO {table}(id, {fields}) VALUES (?, {slots})", (key, *values.values()))
        return dict(values, id=key)

    def _persist(self, table, key, data):
        # '연결 추가'에서 새 서버를 함께 입력하면 두 행을 한 트랜잭션에 저장한다.
        server = None
        with closing(self._db()) as db, db:
            if data is None:
                db.execute(f"DELETE FROM {table} WHERE id=?", (key,))
                return None, None
            if table == "connections" and "server" in data:
                if "server_id" in data:
                    raise CatalogError("기존 서버와 새 서버 중 하나를 선택하세요.")
                server = self._store(db, "servers", None, _server(data.pop("server")))
                data["server_id"] = server["id"]
            values = _server(data) if table == "servers" else _connection(data)
            return self._store(db, table, key, values), server

    def _persist_order(self, ids):
        with closing(self._db()) as db, db:
            db.execute("DELETE FROM connection_order")
            db.executemany("INSERT INTO connection_order(position, id) VALUES (?, ?)", enumerate(ids))

    async def move(self, key, data):
        before = data.get("before")
        if (data.keys() != {"before"} or before == key or
                (before is not None and not _valid_id(before))):
            raise CatalogError("이동할 위치를 확인하세요.")
        # 다른 기기에서 추가하거나 이동한 나머지 항목의 상대 순서를 유지한다.
        async with self._writes:
            if key not in self.connections or (before and before not in self.connections):
                raise CatalogError("이미 삭제된 연결입니다.", 404)
            ids = list(self.connections)
            ids.remove(key)
            ids.insert(ids.index(before) if before else len(ids), key)
            if ids != list(self.connections):
                await to_thread.run_sync(self._persist_order, ids)
                self.connections = {item: self.connections[item] for item in ids}

    async def change(self, table, key, data):
        if table not in ("servers", "connections"):
            raise CatalogError("알 수 없는 목록입니다.", 404)
        if table == "connections" and key:
            old = self.connections.get(key)
            if not old:
                raise CatalogError("저장된 연결이 없습니다.", 404)
            # 같은 ID로 진행 중인 attach/기동만 기다린다. 다른 서버의 SSH는 막지 않는다.
            async with self.transition(key, agent_for(old)):
                return await self._change(table, key, data, old)
        return await self._change(table, key, data)

    async def _change(self, table, key, data, old=None):
        async with self._writes:
            rows = self.servers if table == "servers" else self.connections
            if key and key not in rows:
                raise CatalogError("이미 삭제된 항목입니다.", 404)
            if old:
                if rows[key] is not old:
                    raise CatalogError("다른 기기에서 변경했습니다. 다시 열어주세요.", 409)
                if data is None or old["method"] != data.get("method"):
                    running = (self.file_tabs if old["method"] == "sftp"
                               else self.manager.live_shells())
                    if running.get(key):
                        raise CatalogError("먼저 사용 중인 연결을 종료하세요.", 409)
            try:
                row, server = await to_thread.run_sync(self._persist, table, key, data)
            except sqlite3.IntegrityError as exc:
                if "FOREIGN KEY" in str(exc):
                    raise CatalogError("서버를 참조하는 연결이 있거나 서버가 삭제됐습니다.", 409) from None
                raise CatalogError("같은 이름이 이미 있습니다.", 409) from None
            if server:
                self.servers[server["id"]] = server
            if row:
                rows[row["id"]] = row
            else:
                del rows[key]
            return row
