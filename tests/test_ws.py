"""WebSocket 프로토콜과 PTY 세션 — 이 저장소의 실제 스모크 테스트.

진짜 서버에 진짜 셸을 띄우고 입력·출력·리사이즈·재접속 replay까지 왕복시킨다.
AGENTS.md "Session invariants"와 "WebSocket contract"에 적힌 것들이 대상이다.
"""
from __future__ import annotations

import json
import os
import pwd
import re
import shlex
import threading
import time

import pytest
from server.session import Session
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

RECV_TIMEOUT = 20.0


def test_remote_command_quotes_project_environment():
    """원격 설정값은 셸 코드가 아니라 env argv 한 요소로 도착해야 한다."""
    session = object.__new__(Session)
    session.ssh = "user@remote"
    session.transport = None
    session.cwd = "/work/a project"
    session.project_env = {"PROJECT_VALUE": "space ; $(not-a-command)"}

    base = ["env", "PROJECT_VALUE=space ; $(not-a-command)", "bash", "-l"]
    inner = f"cd {shlex.quote(session.cwd)} && exec {shlex.join(base)}"
    assert session._command() == ["ssh", "-t", "user@remote", inner]


def ws_connect(h, path: str, *, token: str | None = None, origin: str | None = ""):
    """`origin=""`는 기본값(서버 Origin)을, `origin=None`은 헤더 생략을 뜻한다."""
    headers = {}
    if origin == "":
        origin = h.origin
    if origin is not None:
        headers["Origin"] = origin
    if token:
        headers["Cookie"] = f"wterm_token={token}"
    return connect(f"{h.ws_url}{path}", additional_headers=headers, open_timeout=15)


# 재접속에서 replay 버퍼(바이너리)는 status 텍스트보다 **먼저** 도착한다 — 라우트가
# attach()로 버퍼를 흘려보낸 뒤에 status를 보내기 때문이다. status_message가 그 사이의
# 바이너리를 그냥 버리면 뒤따르는 recv_until은 이미 지나간 출력을 기다리다 타임아웃한다.
# 재접속이 빠르면 버퍼가 거의 비어 있어 드러나지 않지만(그래서 오래 안 보였다), 로그아웃
# 왕복처럼 시간이 걸리면 세션 출력 전체가 한 프레임에 실려 사라진다. 건너뛴 출력은
# 소켓에 달아 두고 다음 recv_until이 먼저 소비한다.


def _take_skipped(ws) -> str:
    seen = getattr(ws, "_skipped_output", "")
    ws._skipped_output = ""
    return seen


def recv_until(ws, marker: str, timeout: float = RECV_TIMEOUT) -> str:
    """마커가 나올 때까지 터미널 출력을 모은다. JSON 텍스트 메시지는 건너뛴다."""
    seen = _take_skipped(ws)
    if marker in seen:
        return seen
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        msg = ws.recv(timeout=max(0.1, deadline - time.monotonic()))
        if isinstance(msg, bytes):
            seen += msg.decode("utf-8", "replace")
            if marker in seen:
                return seen
    raise AssertionError(f"{timeout}초 안에 {marker!r}를 보지 못함. 받은 출력:\n{seen}")


def pid_alive(pid: int) -> bool:
    """이 pid가 아직 살아 있는가. 서버가 같은 기계의 진짜 프로세스라 이렇게 본다."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # 남의 소유지만 존재는 한다
    return True


def send_line(ws, line: str) -> None:
    ws.send(json.dumps({"type": "input", "data": line + "\n"}))


def end_shell(ws, timeout: float = RECV_TIMEOUT) -> None:
    """`exit`로 셸을 정상 종료시키고 exit 알림까지 확인한다.

    테스트가 연 세션을 스스로 닫아 teardown을 일정하게 만들고, 시그널 종료가 아닌
    정상 exit 알림 경로도 이곳에서 확인한다.

    `true`를 먼저 보내는 이유: 인자 없는 `exit`는 `$?`를 그대로 반환하는데, 그
    시점의 `$?`는 셸 시작 파일이 남긴 값이다. macOS `/etc/bashrc`의 마지막 줄이
    `[ -r "/etc/bashrc_$TERM_PROGRAM" ] && . ...` 이고, 데몬처럼 TERM_PROGRAM이
    없는 환경에서는 이 줄이 거짓이라 rc 파일이 1을 남긴 채 끝난다 (로그인 셸만
    /etc/profile → /etc/bashrc를 타므로 평소 터미널에서는 드러나지 않는다).
    검사하려는 것은 서버가 자식의 종료 코드를 그대로 전달하는가이지 남의 rc
    파일 내용이 아니므로, 시작 상태를 0으로 맞춰 놓고 종료시킨다.
    """
    send_line(ws, "true")
    send_line(ws, "exit")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        msg = ws.recv(timeout=max(0.1, deadline - time.monotonic()))
        if isinstance(msg, bytes):
            continue
        payload = json.loads(msg)
        if payload["type"] == "exit":
            assert payload["code"] == 0
            return
    raise AssertionError("셸 종료 후 exit 알림이 오지 않았다")


def status_message(ws) -> str:
    msg = ws.recv(timeout=RECV_TIMEOUT)
    while isinstance(msg, bytes):  # 셸 출력이나 replay 버퍼가 먼저 오는 경우
        ws._skipped_output = _take_skipped(ws) + msg.decode("utf-8", "replace")
        msg = ws.recv(timeout=RECV_TIMEOUT)
    payload = json.loads(msg)
    assert payload["type"] == "status"
    return payload["message"]


def project_status(ws, **expected):
    """상태 채널에서 demo가 원하는 라이브 상태가 될 때까지 스냅샷을 읽는다."""
    deadline = time.monotonic() + RECV_TIMEOUT
    last = None
    while time.monotonic() < deadline:
        msg = ws.recv(timeout=max(0.1, deadline - time.monotonic()))
        if not isinstance(msg, str):
            continue
        payload = json.loads(msg)
        if payload.get("type") != "projects":
            continue
        last = next(p for p in payload["projects"] if p["name"] == "demo")
        if all(last.get(key) == value for key, value in expected.items()):
            return last
    raise AssertionError(f"프로젝트 상태가 {expected!r}로 바뀌지 않음: {last!r}")


def race_two_connections(h, token: str, path: str) -> list[tuple[str, object]]:
    """두 연결이 모두 attach 구간에 들어갈 때까지 승자도 닫지 않고 붙들어 둔다."""
    barrier = threading.Barrier(3)
    release = threading.Event()
    staged = threading.Event()
    lock = threading.Lock()
    stage_count = 0
    outcomes: list[tuple[str, object]] = []

    def worker(label: str) -> None:
        nonlocal stage_count
        ws = None
        try:
            barrier.wait()
            ws = ws_connect(h, path, token=token)
            message = status_message(ws)
            with lock:
                outcomes.append(("status", message))
        except ConnectionClosed as exc:
            with lock:
                outcomes.append(("closed", exc.rcvd.code if exc.rcvd else None))
        finally:
            with lock:
                stage_count += 1
                if stage_count == 2:
                    staged.set()

        if ws is not None:
            try:
                assert release.wait(RECV_TIMEOUT)
                send_line(ws, f"echo RACE-OWNER-{label}")
                recv_until(ws, f"RACE-OWNER-{label}", timeout=5)
                with lock:
                    outcomes.append(("owner", label))
            except ConnectionClosed as exc:
                with lock:
                    outcomes.append(("closed", exc.rcvd.code if exc.rcvd else None))
            finally:
                ws.close()

    threads = [threading.Thread(target=worker, args=(label,)) for label in ("A", "B")]
    for thread in threads:
        thread.start()
    barrier.wait()
    assert staged.wait(RECV_TIMEOUT), outcomes
    release.set()
    for thread in threads:
        thread.join(RECV_TIMEOUT)
        assert not thread.is_alive(), outcomes
    return outcomes


# ── 접속 거부 경로 ───────────────────────────────────────────────────
#
# 오리진 검사만 ws.accept() 전에 닫는다. Starlette이 핸드셰이크를 HTTP 403으로
# 끝내 close code가 전달되지 않는데, 4403은 그것이 의도한 동작이다 — 공격자
# 페이지가 열린 소켓을 단 한 순간도 쥐지 못하는 쪽이 낫고 원인은 서버 로그에
# 남는다. 나머지 거절은 accept 뒤라 close code가 그대로 도착한다.


@pytest.mark.parametrize(
    "origin",
    [
        None,                       # Origin 없음
        "https://evil.example",     # 다른 사이트
    ],
)
def test_bad_origin_fails_handshake(start_server, origin):
    h = start_server()
    token = h.login()
    with pytest.raises(InvalidStatus) as exc:
        ws_connect(h, "/ws/demo", token=token, origin=origin)
    assert exc.value.response.status_code == 403


@pytest.mark.parametrize(
    "path, code",
    [
        ("/ws/not-whitelisted", 4404),   # 화이트리스트 밖
        ("/ws/demo?agent=bogus", 4400),  # 지원하지 않는 접속 방식
        ("/ws/demo?mode=resume", 4400),
        ("/ws/demo?mode=continue", 4400),
    ],
)
def test_rejected_after_accept_delivers_close_code(start_server, path, code):
    """close code가 도착해야 클라이언트가 원인을 알고 재연결을 멈춘다."""
    h = start_server()
    token = h.login()
    with ws_connect(h, path, token=token) as ws:
        with pytest.raises(ConnectionClosed) as exc:
            ws.recv(timeout=RECV_TIMEOUT)
    assert exc.value.rcvd.code == code


def test_unauthenticated_ws_closes_with_4401(start_server):
    """인증 실패는 클라이언트가 재로그인 화면을 띄울 수 있게 4401로 알린다."""
    h = start_server()
    with ws_connect(h, "/ws/demo") as ws:
        with pytest.raises(ConnectionClosed) as exc:
            ws.recv(timeout=RECV_TIMEOUT)
    assert exc.value.rcvd.code == 4401


def test_unauthenticated_unknown_project_still_says_4401(start_server):
    """인증 없는 상대에게 화이트리스트 내용을 알려주지 않는다 (4404가 아니라 4401)."""
    h = start_server()
    with ws_connect(h, "/ws/not-whitelisted") as ws:
        with pytest.raises(ConnectionClosed) as exc:
            ws.recv(timeout=RECV_TIMEOUT)
    assert exc.value.rcvd.code == 4401


def test_project_status_websocket_uses_same_security_boundary(start_server):
    """상태 전용 소켓도 터미널과 같은 Origin 선검사와 4401 계약을 지킨다."""
    h = start_server()
    token = h.login()
    with pytest.raises(InvalidStatus) as exc:
        ws_connect(h, "/api/projects/ws", token=token, origin=None)
    assert exc.value.response.status_code == 403

    with ws_connect(h, "/api/projects/ws") as ws:
        with pytest.raises(ConnectionClosed) as exc:
            ws.recv(timeout=RECV_TIMEOUT)
    assert exc.value.rcvd.code == 4401


# ── PTY 왕복 ─────────────────────────────────────────────────────────


def test_project_status_websocket_pushes_session_lifecycle(start_server):
    """브라우저 폴링 없이 세션 시작·자연 종료·명시 종료가 즉시 배지에 도달한다."""
    h = start_server()
    token = h.login()
    client = h.client(headers={"Origin": h.origin, "Cookie": f"wterm_token={token}"})

    with ws_connect(h, "/api/projects/ws", token=token) as state:
        project_status(state, shell_live=False)

        # 자연 종료는 Session._handle_exit 경로다.
        with ws_connect(h, "/ws/demo?agent=shell", token=token) as shell:
            status_message(shell)
            project_status(state, shell_live=True)
            end_shell(shell)
        project_status(state, shell_live=False)

        # 명시 종료는 terminate 진입 즉시 라이브 판정에서 빠져야 한다.
        with ws_connect(h, "/ws/demo?agent=shell", token=token) as shell:
            status_message(shell)
            project_status(state, shell_live=True)
            response = client.post(
                "/api/session/end?project=demo&agent=shell", timeout=40.0
            )
            assert response.status_code == 200
            project_status(state, shell_live=False)



def test_shell_session_roundtrip(start_server):
    h = start_server()
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        assert "셸" in status_message(ws)

        # 입력이 실제로 실행된다 (에코된 입력 자체와 구별되는 출력을 쓴다).
        send_line(ws, r"printf '\033[32mWTERM-%s-OK\033[0m\n' $((21 * 2))")
        recv_until(ws, "\x1b[32mWTERM-42-OK\x1b[0m")

        # 리사이즈가 PTY의 winsize까지 내려간다.
        ws.send(json.dumps({"type": "resize", "cols": 100, "rows": 40}))
        send_line(ws, "stty size")
        recv_until(ws, "40 100")

        status = h.client(headers={"Origin": h.origin, "Cookie": f"wterm_token={token}"})
        (demo,) = status.get("/api/projects").json()
        assert demo["shell_live"] is True

        end_shell(ws)


def test_default_session_is_a_login_shell_and_only_receives_project_env(
    start_server, project_dir
):
    """기존 설정이 있어도 셸에는 -l과 프로젝트 환경만 전달한다."""
    shell = project_dir / "test-login-shell"
    shell.write_text(
        "#!/bin/sh\n"
        "printf 'ARGS='\n"
        'for arg in "$@"; do printf "<%s>" "$arg"; done\n'
        'printf "\\nPROJECT_ENV=<%s>\\n" "$WTERM_PROJECT_VALUE"\n'
        'exec /bin/bash "$@"\n',
        encoding="utf-8",
    )
    shell.chmod(0o755)
    h = start_server(
        env={"SHELL": str(shell)},
        projects=[{
            "name": "demo", "path": str(project_dir),
            "args": {"claude": ["--model", "configured model"]},
            "env": {"WTERM_PROJECT_VALUE": "space;$HOME"},
        }],
    )
    with ws_connect(h, "/ws/demo", token=h.login()) as ws:
        assert "셸" in status_message(ws)
        seen = recv_until(ws, "PROJECT_ENV=<space;$HOME>")
        assert seen.splitlines()[0] == "ARGS=<-l>"
        end_shell(ws)


def test_malformed_messages_do_not_kill_the_session(start_server):
    """프로토콜 경계에서 잘못된 메시지는 조용히 무시되어야 한다.

    걸러지지 않으면 예외가 수신 루프 밖으로 나가 소켓이 닫힌다. 자기 세션만
    끊는 자해라 보안 문제는 아니지만, 버그난 클라이언트는 원인 모를 단절을 겪고
    서버 로그에는 트레이스백만 쌓인다. 잘못된 JSON은 원래 무시하고 있었으므로
    나머지도 같은 규칙으로 맞춘 것이다.
    """
    h = start_server()
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        for bad in (
            "이건 JSON이 아니다",                                   # JSON이 아님
            "5",                                                    # JSON이지만 객체가 아님
            b"\x00\x01\x02",                                        # 바이너리 프레임
            json.dumps({"type": "resize"}),                         # cols/rows 없음
            json.dumps({"type": "resize", "cols": "80", "rows": "24"}),  # 숫자가 아님
            json.dumps({"type": "resize", "cols": 99999, "rows": 24}),   # winsize 범위 밖
            json.dumps({"type": "input", "data": {"nope": 1}}),      # data가 문자열이 아님
            json.dumps({"type": "없는타입"}),
        ):
            ws.send(bad)

        # 위 리사이즈가 struct.error를 냈다면 이 시점에 소켓은 이미 닫혀 있다.
        ws.send(json.dumps({"type": "resize", "cols": 100, "rows": 40}))
        send_line(ws, "stty size")
        recv_until(ws, "40 100")
        end_shell(ws)


def test_reconnect_replays_buffer(start_server):
    """유예 시간 안에 다시 붙으면 같은 프로세스에 화면까지 복원된다."""
    h = start_server()
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        send_line(ws, "echo BEFORE-DETACH")
        recv_until(ws, "BEFORE-DETACH")

    with ws_connect(h, "/ws/demo?agent=shell&mode=attach", token=token) as ws:
        assert "재접속" in status_message(ws)
        recv_until(ws, "BEFORE-DETACH")  # replay 버퍼
        send_line(ws, "echo AFTER-REATTACH")
        recv_until(ws, "AFTER-REATTACH")
        end_shell(ws)


def test_second_client_replaces_first(start_server):
    """세션당 붙을 수 있는 WebSocket은 하나. 밀려난 쪽은 4000으로 닫힌다."""
    h = start_server()
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as first:
        status_message(first)
        with ws_connect(h, "/ws/demo?agent=shell", token=token) as second:
            status_message(second)
            with pytest.raises(ConnectionClosed) as exc:
                while True:
                    first.recv(timeout=RECV_TIMEOUT)
            assert exc.value.rcvd.code == 4000

            send_line(second, "echo SECOND-OWNS-IT")
            recv_until(second, "SECOND-OWNS-IT")
            end_shell(second)


def test_two_concurrent_attach_requests_leave_exactly_one_owner(start_server):
    """동시 attach는 같은 PTY를 공유하되 마지막 소켓 하나만 소유한다."""
    h = start_server()
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as initial:
        status_message(initial)
        send_line(initial, "echo ORIGINAL-SESSION")
        recv_until(initial, "ORIGINAL-SESSION")

    outcomes = race_two_connections(h, token, "/ws/demo?agent=shell&mode=attach")
    assert len([value for kind, value in outcomes if kind == "owner"]) == 1, outcomes
    assert 4000 in [value for kind, value in outcomes if kind == "closed"], outcomes


def test_two_concurrent_first_connections_register_one_session(start_server):
    """라이브 세션이 없을 때 동시 접속해도 셸을 하나만 등록하고 마지막 소켓만 소유한다."""
    h = start_server()
    token = h.login()
    outcomes = race_two_connections(h, token, "/ws/demo")
    assert len([value for kind, value in outcomes if kind == "owner"]) == 1, outcomes
    assert 4000 in [value for kind, value in outcomes if kind == "closed"], outcomes

    c = h.client(headers={"Origin": h.origin, "Cookie": f"wterm_token={token}"})
    (demo,) = c.get("/api/projects").json()
    assert demo["shell_live"] is True
    assert c.post("/api/session/end?project=demo&agent=shell", timeout=40).json()["ended"]


def test_concurrent_attach_and_end_have_a_linearizable_result(start_server):
    """attach/end의 순서가 어느 쪽이든 결과는 그 한 순서로 설명 가능해야 한다."""
    h = start_server()
    token = h.login()
    c = h.client(headers={"Origin": h.origin, "Cookie": f"wterm_token={token}"})
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as initial:
        status_message(initial)

    barrier = threading.Barrier(3)
    result: dict[str, object] = {}

    def open_shell() -> None:
        barrier.wait()
        try:
            with ws_connect(h, "/ws/demo?agent=shell&mode=attach", token=token) as ws:
                result["status"] = status_message(ws)
                if "재접속" in result["status"]:
                    # attach가 먼저였다. 뒤따르는 명시적 종료가 이 소켓을 닫아야 한다.
                    while True:
                        ws.recv(timeout=RECV_TIMEOUT)
                send_line(ws, "echo NEW-SURVIVED")
                recv_until(ws, "NEW-SURVIVED", timeout=5)
                result["new_live"] = True
        except ConnectionClosed as exc:
            result["new_close"] = exc.rcvd.code if exc.rcvd else None

    def end_current() -> None:
        barrier.wait()
        result["ended"] = c.post(
            "/api/session/end?project=demo&agent=shell", timeout=40
        ).json()["ended"]

    threads = [threading.Thread(target=open_shell), threading.Thread(target=end_current)]
    for thread in threads:
        thread.start()
    barrier.wait()
    for thread in threads:
        thread.join(45)
        assert not thread.is_alive(), result

    assert result["ended"] is True
    (demo,) = c.get("/api/projects").json()
    if result.get("new_live"):
        assert "시작" in result["status"]
        assert demo["shell_live"] is True  # end → attach
        c.post("/api/session/end?project=demo&agent=shell", timeout=40)
    else:
        assert result.get("new_close") == 4409  # attach → end
        assert demo["shell_live"] is False


def test_grace_expiry_racing_reconnect_never_attaches_a_dying_pty(start_server):
    """grace 경계의 reconnect는 옛 PTY 또는 새 PTY 중 하나에 온전히 붙는다."""
    h = start_server(grace_seconds=1)
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        send_line(ws, "echo BEFORE-GRACE-RACE")
        recv_until(ws, "BEFORE-GRACE-RACE")

    time.sleep(1.0)
    with ws_connect(h, "/ws/demo?agent=shell&mode=attach", token=token) as ws:
        message = status_message(ws)
        assert "재접속" in message or "시작" in message
        send_line(ws, "echo AFTER-GRACE-RACE")
        recv_until(ws, "AFTER-GRACE-RACE")
        end_shell(ws)


def test_login_shell_falls_back_to_passwd_entry(start_server):
    """$SHELL이 없는 환경(=데몬)에서도 사용자의 로그인 셸을 띄운다.

    launchd/systemd는 로그인 셸을 거치지 않아 $SHELL을 주지 않는다. 환경변수만
    보면 zsh 사용자가 **부팅 자동 기동일 때만** bash를 받게 되는데, 그 차이는
    손으로 띄워서는 절대 재현되지 않는다. 그래서 passwd 엔트리에서 직접 읽는다.
    """
    expected = pwd.getpwuid(os.getuid()).pw_shell or "/bin/sh"
    h = start_server(env={"SHELL": None})
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        # argv[0]이 곧 띄운 셸의 경로다. 입력 에코와 구별되도록 계산식을 섞는다.
        send_line(ws, 'echo "SH$((1 + 1))-IS:$0:"')
        recv_until(ws, f"SH2-IS:{expected}:")
        end_shell(ws)


def test_missing_shell_binary_reports_exit(start_server):
    """실행할 로그인 셸이 없으면 종료 코드를 알려준다."""
    h = start_server(env={"SHELL": "/no-such-directory/missing-shell"})
    token = h.login()
    with ws_connect(h, "/ws/demo", token=token) as ws:
        deadline = time.monotonic() + RECV_TIMEOUT
        while time.monotonic() < deadline:
            msg = ws.recv(timeout=max(0.1, deadline - time.monotonic()))
            if isinstance(msg, bytes):
                continue
            payload = json.loads(msg)
            if payload["type"] == "exit":
                assert payload["code"] == 127  # execvpe 실패
                return
        raise AssertionError("exit 메시지가 오지 않았다")


def test_removed_modes_never_start_an_ssh_process(
    start_server, project_dir
):
    """목록 조회나 지원 종료된 요청은 원격 호스트에 접근하지 않는다."""
    bin_dir = project_dir / "fake-ssh-bin"
    bin_dir.mkdir(exist_ok=True)
    calls = project_dir / "fake-ssh-calls"
    calls.unlink(missing_ok=True)
    fake_ssh = bin_dir / "ssh"
    fake_ssh.write_text(
        "#!/bin/sh\n"
        f"printf '%s\\n' \"$*\" >> {shlex.quote(str(calls))}\n"
        "exit 255\n",
        encoding="utf-8",
    )
    fake_ssh.chmod(0o755)
    h = start_server(
        env={"PATH": f"{bin_dir}:/usr/bin:/bin"},
        projects=[{"name": "demo", "path": "/remote/work", "ssh": "new-host"}],
    )
    token = h.login()

    with ws_connect(h, "/api/projects/ws", token=token) as state:
        project_status(state, shell_live=False)
    for query in ("agent=claude&mode=resume", "agent=codex", "mode=continue", "mode=resume", "mode=new"):
        with ws_connect(h, "/ws/demo?" + query, token=token) as ws:
            with pytest.raises(ConnectionClosed) as exc:
                ws.recv(timeout=RECV_TIMEOUT)
        assert exc.value.rcvd.code == 4400
    assert not calls.exists()


def test_legacy_shell_query_param(start_server):
    """예전 URL(`shell=1`)은 계속 동작해야 한다."""
    h = start_server()
    token = h.login()
    with ws_connect(h, "/ws/demo?shell=1", token=token) as ws:
        assert "셸" in status_message(ws)
        send_line(ws, "echo LEGACY-OK")
        recv_until(ws, "LEGACY-OK")
        end_shell(ws)


# ── 유휴 종료 ────────────────────────────────────────────────────────


def test_idle_session_is_closed_and_reaped(start_server, project_dir):
    """탭을 열어둔 채 잊은 세션은 grace가 잡지 못한다 — 그건 연결이 끊겨야 도는
    타이머다. idle_seconds가 켜져 있으면 조용한 세션이 스스로 정리되어야 하고,
    그때 자식 프로세스까지 실제로 죽어야 한다 (닫힌 소켓만으로는 아무것도 안 끝난다).

    4408로 닫는 이유는 app.js의 자동 재연결 때문이다. 평범한 단절로 보이면
    방금 정리한 세션이 곧바로 다시 뜬다.
    """
    pid_marker = project_dir / "idle-shell.pid"  # 셸의 cwd는 프로젝트 경로다
    pid_marker.unlink(missing_ok=True)

    h = start_server(idle_seconds=3)
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        send_line(ws, f"echo $$ > {pid_marker.name}")
        recv_until(ws, pid_marker.name)
        child_pid = _read_pid(pid_marker)

        # 여기서부터 양쪽 다 조용하다. 서버가 먼저 말을 걸어와야 한다.
        with pytest.raises(ConnectionClosed) as exc:
            while True:
                msg = ws.recv(timeout=RECV_TIMEOUT)
                if isinstance(msg, str):
                    payload = json.loads(msg)
                    assert payload["type"] == "status"
                    assert "종료" in payload["message"]
    assert exc.value.rcvd.code == 4408

    # 기본 대화형 셸은 첫 SIGHUP에 끝나지만 전체 에스컬레이션 예산 안에서 회수돼야 한다.
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        try:
            os.kill(child_pid, 0)
        except ProcessLookupError:
            return
        time.sleep(0.2)
    raise AssertionError(f"유휴 종료 후에도 자식 프로세스 {child_pid}가 살아 있다")


def test_activity_keeps_a_session_alive(start_server):
    """사람 없이 오래 도는 자동 실행을 유휴로 잡아 죽이는 쪽이 훨씬 비싼 오답이다.
    그래서 활동은 입력과 출력 **양쪽**으로 세고, 어느 쪽이든 있으면 타이머가 선다."""
    h = start_server(idle_seconds=4)
    token = h.login()
    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        for i in range(3):  # 4.5초 — 리셋이 없으면 이 사이에 죽는다
            time.sleep(1.5)
            send_line(ws, f"echo STILL-HERE-{i}")
            recv_until(ws, f"STILL-HERE-{i}")
        end_shell(ws)


def _read_pid(path, timeout: float = 20.0) -> int:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            return int(path.read_text().strip())
        except (OSError, ValueError):
            time.sleep(0.1)
    raise AssertionError(f"셸이 {timeout}초 안에 {path}를 쓰지 않았다")


# ── 명시적 종료 ──────────────────────────────────────────────────────


def test_end_session_kills_the_child_and_closes_with_4409(start_server, project_dir):
    """탭을 닫는 것은 종료가 아니라 분리다(그래야 다시 열 때 화면이 복원된다).
    세션을 실제로 끝내는 경로는 이것뿐이므로, 소켓만 닫고 프로세스가 남으면
    버튼이 거짓말을 하는 셈이 된다.

    4409로 닫는 이유는 4408과 같다 — 평범한 단절로 보이면 app.js의 자동 재연결이
    방금 끝낸 세션을 곧바로 새로 띄운다.
    """
    pid_marker = project_dir / "end-shell.pid"  # 셸의 cwd는 프로젝트 경로다
    pid_marker.unlink(missing_ok=True)

    h = start_server()
    token = h.login()
    c = h.client(headers={"Origin": h.origin, "Cookie": f"wterm_token={token}"})

    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        send_line(ws, f"echo $$ > {pid_marker.name}")
        recv_until(ws, pid_marker.name)
        child_pid = _read_pid(pid_marker)

        # 응답은 프로세스 회수가 끝난 뒤에 온다. 기본 셸은 첫 SIGHUP에 끝난다.
        r = c.post("/api/session/end?project=demo&agent=shell", timeout=40.0)
        assert r.status_code == 200, r.text
        assert r.json()["ended"] is True

        with pytest.raises(ConnectionClosed) as exc:
            while True:
                ws.recv(timeout=RECV_TIMEOUT)
    assert exc.value.rcvd.code == 4409

    with pytest.raises(ProcessLookupError):
        os.kill(child_pid, 0)
    (demo,) = c.get("/api/projects").json()
    assert demo["shell_live"] is False

    # 끝낼 것이 없어도 200이다 — 누른 사람이 원한 상태가 이미 그것이다.
    assert c.post("/api/session/end?project=demo&agent=shell").json()["ended"] is False


def test_a_terminating_session_is_not_live(start_server, project_dir):
    """종료가 끝나기 전까지 그 세션은 라이브가 아니다.

    종료는 SIGHUP → SIGTERM → SIGKILL로 올라가고, 자식이 그것을 다 버티면 SIGKILL
    까지 SIGTERM_WAIT초가 걸린다. 그동안 `alive`는 아직 True인데, 그 상태를 라이브로
    내주면 두 가지가 깨진다: 사이드바 배지가 곧 사라질 세션을 켜 두고, attach가
    죽어가는 PTY에 화면을 물려준다 (fd가 정리되는 순간 아무 알림 없이 멎는다).

    같은 창이 유예 만료 직후에도 열린다 — 그 경로는 재현이 비싸서 여기서는 명시적
    종료로 같은 상태를 만든다.

    창을 만들려면 자식이 SIGHUP과 SIGTERM을 **둘 다** 버텨야 한다. 대화형 bash는
    SIGTERM만 기본으로 무시하므로 HUP은 여기서 직접 막는다. 예전에는 SIGTERM을
    먼저 보냈던 터라 그것만으로 10초가 났지만, 지금은 SIGHUP이 먼저 가고 셸이
    그 자리에서 죽는다 — 그 즉시성이 종료 버튼의 요점이라 여기서 되돌릴 것이
    아니라, 이 테스트가 필요한 조건을 명시적으로 만들어야 한다.
    """
    h = start_server()
    token = h.login()
    c = h.client(headers={"Origin": h.origin, "Cookie": f"wterm_token={token}"})

    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        # 트랩이 **실제로 걸린 뒤에** 종료를 시작해야 한다. 입력의 에코는 셸이
        # 그 줄을 실행하기 전에도 돌아오므로, 에코와 구별되는 출력을 기다린다 —
        # 그러지 않으면 트랩이 걸리기 전에 SIGHUP이 도착해 셸이 즉사하고, 이
        # 테스트는 창을 못 본 채 통과 여부가 경합으로 갈린다.
        send_line(ws, "trap '' HUP; echo TRAP-$((21 * 2))-SET")
        recv_until(ws, "TRAP-42-SET")

    end = threading.Thread(
        target=lambda: c.post("/api/session/end?project=demo&agent=shell", timeout=40.0)
    )
    end.start()
    # 첫 조회가 POST보다 먼저 서버에 닿을 수 있으므로 "언제나 False"로는 못 쓴다.
    # 판정은 **종료가 끝나기 전에** 라이브가 꺼지는가다: 고치기 전에는 SIGKILL로
    # 자식이 거둬질 때까지 계속 True라 이 창 안에서 한 번도 False를 못 본다.
    went_down_while_ending = False
    try:
        deadline = time.monotonic() + 30
        while end.is_alive() and time.monotonic() < deadline:
            (demo,) = c.get("/api/projects").json()
            if demo["shell_live"] is False:
                went_down_while_ending = True
                break
            time.sleep(0.1)
    finally:
        end.join(timeout=40)
    assert went_down_while_ending, "종료가 끝날 때까지 세션이 라이브로 남아 있었다"

    (demo,) = c.get("/api/projects").json()
    assert demo["shell_live"] is False


def test_end_hangs_up_background_jobs(start_server):
    """종료는 셸이 띄운 백그라운드 잡까지 정리한다 — `exit`과 같은 결과여야 한다.

    대화형 셸은 잡 컨트롤을 켜고 돌아서 잡마다 자기 프로세스 그룹을 만든다.
    killpg가 때리는 것은 셸의 그룹뿐이라 잡에는 아무것도 닿지 않고, 포그라운드
    잡은 셸이 죽을 때 커널이 보내는 SIGHUP에 걸리지만 백그라운드 잡은 그것도
    아니다. SIGTERM/SIGKILL만 보내던 시절에는 그래서 종료 버튼이 고아 프로세스를
    남겼다 — 사용자가 `exit`을 쳤을 때는 셸이 자기 잡 전체에 HUP을 돌려 남지
    않는데도. 지금은 SIGHUP이 먼저 가고 셸이 그 종료 경로를 정상적으로 탄다.

    잡의 pid는 테스트 프로세스에서 직접 확인한다. 서버가 같은 기계의 진짜
    프로세스라 자식 손자까지 pid로 볼 수 있다.
    """
    h = start_server()
    token = h.login()
    c = h.client(headers={"Origin": h.origin, "Cookie": f"wterm_token={token}"})

    with ws_connect(h, "/ws/demo?agent=shell", token=token) as ws:
        status_message(ws)
        # 에코와 구별되는 출력에서 pid를 읽는다 (`$!`는 실행돼야 숫자가 된다).
        # `$!` 뒤에는 공백을 둔다 — 대화형 bash의 히스토리 확장이 `!-`를
        # 이벤트 참조로 읽어 "event not found"로 끝난다.
        send_line(ws, "sleep 600 & echo J$((21 * 2))-$! END")
        out = recv_until(ws, "J42-")
        job_pid = int(re.search(r"J42-(\d+) END", out).group(1))

    assert pid_alive(job_pid), "백그라운드 잡이 뜨지 않았다 — 테스트 전제가 깨짐"
    try:
        # 고쳐지기 전에는 이 POST가 SIGKILL까지 10초를 꽉 채운다. 기본 타임아웃으로
        # 두면 실패가 HTTP 타임아웃으로 나서 무엇이 깨졌는지 안 보인다.
        res = c.post("/api/session/end?project=demo&agent=shell", timeout=40.0)
        assert res.json()["ended"] is True
        deadline = time.monotonic() + 15
        while pid_alive(job_pid) and time.monotonic() < deadline:
            time.sleep(0.1)
        assert not pid_alive(job_pid), "종료 후에도 백그라운드 잡이 살아남았다"
    finally:
        # 실패했을 때 sleep 600을 10분간 남겨두지 않는다.
        try:
            os.kill(job_pid, 9)
        except ProcessLookupError:
            pass


def test_end_session_checks_origin_before_auth_before_whitelist(start_server):
    """상태를 바꾸는 POST라 /api/logout과 같은 검사를 받아야 한다.

    Origin을 보지 않으면 사용자가 방문한 아무 페이지의 fetch 한 줄로 남의 세션이
    끊긴다. 인증을 화이트리스트보다 먼저 보는 것도 WS 라우트와 같은 이유다 —
    순서가 반대면 인증 없는 상대가 404/400 여부로 어떤 프로젝트가 있는지 떠본다.
    """
    h = start_server()
    token = h.login()
    url = "/api/session/end?project=demo&agent=shell"

    cookie = f"wterm_token={token}"
    evil = h.client(headers={"Origin": "https://evil.example", "Cookie": cookie})
    assert evil.post(url).status_code == 403
    no_origin = h.client(headers={"Cookie": cookie})  # 브라우저가 보낸 것이 아니다
    assert no_origin.post(url).status_code == 403

    anon = h.client()  # Origin은 맞지만 토큰이 없다
    assert anon.post(url).status_code == 401
    assert anon.post("/api/session/end?project=nope&agent=shell").status_code == 401

    good = h.client(headers={"Origin": h.origin, "Cookie": cookie})
    assert good.post("/api/session/end?project=nope&agent=shell").status_code == 404
    assert good.post("/api/session/end?project=demo&agent=bogus").status_code == 400


def test_removed_agents_and_modes_cannot_take_over_or_end_shell(start_server):
    """예전 클라이언트의 요청이 같은 프로젝트의 셸에 영향을 주면 안 된다."""
    h = start_server()
    token = h.login()
    c = h.client(cookies={"wterm_token": token})
    with ws_connect(h, "/ws/demo", token=token) as shell:
        status_message(shell)
        send_line(shell, "export WTERM_STATE=preserved")
        for query in ("agent=claude", "agent=codex&shell=1", "mode=new", "agent=shell&mode=new"):
            with ws_connect(h, "/ws/demo?" + query, token=token) as ws:
                with pytest.raises(ConnectionClosed) as exc:
                    ws.recv(timeout=RECV_TIMEOUT)
            assert exc.value.rcvd.code == 4400
        for agent in ("claude", "codex"):
            assert c.post(f"/api/session/end?project=demo&agent={agent}").status_code == 400

        send_line(shell, 'echo "STATE=$WTERM_STATE"')
        recv_until(shell, "STATE=preserved")
        assert c.post("/api/session/end?project=demo").json()["ended"] is True
        with pytest.raises(ConnectionClosed) as exc:
            while True:
                shell.recv(timeout=RECV_TIMEOUT)
        assert exc.value.rcvd.code == 4409
