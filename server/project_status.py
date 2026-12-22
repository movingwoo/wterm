"""프로젝트 목록 스냅샷과 상태 WebSocket broadcast.

라우트의 Origin/인증/감사 경계는 main.py가 소유하고, 이 모듈은 인증을 통과한
구독자 집합과 상태 계산만 맡는다. 브라우저 수와 무관하게 상태를 한 번 계산해
같은 직렬화 결과를 모든 구독자에게 전달한다.
"""
from __future__ import annotations

import asyncio
import json
import logging

from fastapi import WebSocket


class ProjectStatusHub:
    """세션과 저장한 연결의 변화를 모든 구독자에게 알린다."""

    def __init__(self, config, manager, catalog=None):
        self.config = config
        self.manager = manager
        self.catalog = catalog
        self._dirty = asyncio.Event()
        self._sockets: set[WebSocket] = set()
        self._log = logging.getLogger("wterm.projects")

    def changed(self) -> None:
        """세션의 라이브 판정이 바뀌었을 때 broadcaster를 깨운다."""
        self._dirty.set()

    def add(self, ws: WebSocket) -> None:
        self._sockets.add(ws)
        self.changed()  # 첫 스냅샷도 단일 계산 경로를 탄다

    def discard(self, ws: WebSocket) -> None:
        self._sockets.discard(ws)

    def snapshot(self) -> list[dict[str, object]]:
        """화이트리스트 프로젝트와 셸 실행 상태의 한 시점 스냅샷."""
        return [
            {
                "name": project.name,
                "path": project.path,
                "ssh": project.ssh,
                "shell_live": self.manager.get_live(f"{project.name}#shell") is not None,
            }
            for project in self.config.projects
        ]

    async def _broadcast(self, payload: str) -> None:
        sockets = list(self._sockets)
        if not sockets:
            return
        results = await asyncio.gather(
            *(ws.send_text(payload) for ws in sockets), return_exceptions=True
        )
        for ws, result in zip(sockets, results):
            if isinstance(result, BaseException):
                self._sockets.discard(ws)

    async def run(self) -> None:
        """첫 구독과 상태 변경 때만 스냅샷을 만든다."""
        while True:
            await self._dirty.wait()
            self._dirty.clear()
            if not self._sockets:
                continue
            try:
                snapshot = {"type": "projects", "projects": self.snapshot()}
                if self.catalog is not None:
                    snapshot.update(self.catalog.snapshot())
                payload = json.dumps(
                    snapshot,
                    ensure_ascii=False,
                )
            except Exception:
                # 조회 실패 하나로 이 태스크가 죽으면 이후 세션 변화도 사라진다.
                self._log.exception("프로젝트 상태 스냅샷 계산 실패")
                continue
            await self._broadcast(payload)
