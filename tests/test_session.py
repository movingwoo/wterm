"""세션 내부 배압/프레임 순서처럼 실제 소켓 밖에서도 고정해야 하는 경계."""
from __future__ import annotations

import asyncio
import json

from server import session as session_mod
from server.session import (
    OUTPUT_HIGH_WATERMARK,
    OUTPUT_LOW_WATERMARK,
    READ_CHUNK,
    WRITE_BUFFER_LIMIT,
    Session,
    SessionManager,
)


class BlockingWebSocket:
    """send_bytes를 막아 읽지 않는 브라우저를 결정적으로 재현한다."""

    def __init__(self):
        self.release = asyncio.Event()
        self.started = asyncio.Event()
        self.events: list[tuple[str, object]] = []

    async def send_bytes(self, data: bytes) -> None:
        self.started.set()
        await self.release.wait()
        self.events.append(("bytes", data))

    async def send_text(self, data: str) -> None:
        self.events.append(("text", json.loads(data)))

    async def close(self, code: int = 1000, reason: str = "") -> None:
        self.events.append(("close", (code, reason)))


def _session() -> Session:
    session = Session("demo#shell", "/tmp", 60)
    session.alive = True
    session.master_fd = 123
    return session


def test_write_buffer_admission_is_a_real_hard_limit(monkeypatch):
    async def scenario():
        session = _session()
        session._writer_registered = True  # 가짜 fd를 loop에 등록하지 않게 한다.
        monkeypatch.setattr(session_mod.os, "write", lambda *_: (_ for _ in ()).throw(
            BlockingIOError()
        ))

        session._write_buffer.extend(b"A" * (WRITE_BUFFER_LIMIT - 1))
        assert session.write_input("B") is False
        assert len(session._write_buffer) == WRITE_BUFFER_LIMIT  # 정확한 경계는 허용

        session._write_buffer[:] = b"A" * (WRITE_BUFFER_LIMIT - 2)
        session._input_dropped = False
        assert session.write_input("한") is True  # UTF-8 3바이트가 남은 2바이트를 넘음
        assert session._write_buffer == b"A" * (WRITE_BUFFER_LIMIT - 2)

        session._write_buffer.clear()
        session._input_dropped = False
        assert session.write_input("Z" * (WRITE_BUFFER_LIMIT + 1)) is True
        assert not session._write_buffer  # 큰 단일 프레임도 한 번은 받는 예외가 없다

    asyncio.run(scenario())


def test_partial_write_and_eagain_keep_exact_utf8_suffix(monkeypatch):
    async def scenario():
        session = _session()
        session._writer_registered = True
        calls = 0

        def partial_then_block(fd, data):
            nonlocal calls
            calls += 1
            if calls == 1:
                return 1
            raise BlockingIOError

        monkeypatch.setattr(session_mod.os, "write", partial_then_block)
        assert session.write_input("한") is False
        assert bytes(session._write_buffer) == "한".encode()[1:]

        # fd가 다시 writable이 된 뒤 남은 두 바이트가 그대로 빠진다.
        session._writer_registered = False
        monkeypatch.setattr(session_mod.os, "write", lambda fd, data: len(data))
        session._flush_write()
        assert not session._write_buffer

    asyncio.run(scenario())


def test_slow_client_caps_pending_output_and_uses_one_writer(monkeypatch):
    async def scenario():
        session = _session()
        ws = BlockingWebSocket()
        paused = 0
        resumed = 0

        def pause():
            nonlocal paused
            paused += 1
            session._pty_reader_paused = True

        def resume():
            nonlocal resumed
            if session._pty_reader_paused:
                resumed += 1
                session._pty_reader_paused = False

        monkeypatch.setattr(session, "_pause_pty_reader", pause)
        monkeypatch.setattr(session, "_resume_pty_reader", resume)
        monkeypatch.setattr(session_mod.os, "read", lambda *_: b"X" * READ_CHUNK)

        await session.attach(ws)
        while not session._pty_reader_paused:
            session._on_pty_readable()  # 대량 출력 자식을 PTY callback 수준에서 재현

        assert paused == 1
        assert OUTPUT_HIGH_WATERMARK <= session._out_pending_bytes
        assert session._out_pending_bytes <= OUTPUT_HIGH_WATERMARK + READ_CHUNK
        writers = [
            task for task in asyncio.all_tasks()
            if task.get_name() == "wterm-output:demo#shell" and not task.done()
        ]
        assert len(writers) == 1

        await ws.started.wait()
        ws.release.set()
        for _ in range(100):
            if session._out_pending_bytes <= OUTPUT_LOW_WATERMARK:
                break
            await asyncio.sleep(0)
        assert session._out_pending_bytes <= OUTPUT_LOW_WATERMARK
        assert resumed == 1
        await session.detach(ws)
        assert session._out_writer_task is None
        assert session._out_pending_bytes == 0

    asyncio.run(scenario())


def test_replay_live_status_and_final_output_exit_close_are_serialized(monkeypatch):
    async def scenario():
        session = _session()
        session.buffer.extend(b"replay")
        monkeypatch.setattr(session_mod.os, "read", lambda *_: b"live")
        # 가짜 fd에서 실제 add/remove_reader를 부르지 않는다.
        monkeypatch.setattr(session, "_pause_pty_reader", lambda: None)
        monkeypatch.setattr(session, "_resume_pty_reader", lambda: None)
        ws = BlockingWebSocket()

        attach = asyncio.create_task(session.attach(ws))
        await ws.started.wait()  # replay send가 막힌 동안 live output이 도착한다.
        session._on_pty_readable()
        ws.release.set()
        await attach
        session.send_status("ready")
        while len(ws.events) < 3:
            await asyncio.sleep(0)
        assert ws.events[:3] == [
            ("bytes", b"replay"),
            ("bytes", b"live"),
            ("text", {"type": "status", "message": "ready"}),
        ]

        # 자연 종료 시 이미 큐에 들어간 마지막 output 뒤에 exit와 close가 붙는다.
        session._enqueue_outbound(session_mod._Outbound("bytes", b"final"))
        monkeypatch.setattr(session, "_cleanup_fd", lambda: None)
        monkeypatch.setattr(session, "_reap", lambda: 7)
        await session._handle_exit()
        assert ws.events[-3:] == [
            ("bytes", b"final"),
            ("text", {"type": "exit", "code": 7}),
            ("close", (1000, "세션이 종료됨")),
        ]
        assert session._out_writer_task is None

    asyncio.run(scenario())


def test_end_rechecks_session_id_after_waiting_for_default_shell_lock(monkeypatch):
    async def unexpected_end(self):
        raise AssertionError("이전 셸의 종료 요청이 교체된 셸에 전달됨")

    monkeypatch.setattr(Session, "end_now", unexpected_end)

    async def scenario():
        manager = SessionManager(60)
        old = _session()
        key = old.project_name
        manager.sessions[key] = old
        async with manager.transition(key):
            end = asyncio.create_task(manager.end(key, session_id=old.session_id))
            await asyncio.sleep(0)
            assert not end.done()
            current = _session()
            manager.sessions[key] = current
        assert not await end
        assert manager.get_live(key, session_id=old.session_id) is None
        assert manager.get_live(key, session_id=current.session_id) is current

    asyncio.run(scenario())


def test_session_transition_lock_is_per_key_not_global():
    async def scenario():
        manager = SessionManager(60)
        slow_entered = asyncio.Event()
        release_slow = asyncio.Event()
        other_finished = asyncio.Event()

        async def slow_transition():
            async with manager.transition("slow#shell"):
                slow_entered.set()
                await release_slow.wait()

        async def other_project_transition():
            await slow_entered.wait()
            async with manager.transition("other#shell"):
                other_finished.set()

        slow = asyncio.create_task(slow_transition())
        other = asyncio.create_task(other_project_transition())
        await asyncio.wait_for(other_finished.wait(), 1)
        assert not slow.done()
        release_slow.set()
        await asyncio.gather(slow, other)

    asyncio.run(scenario())
