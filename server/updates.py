"""GitHub의 공개 W-Term 정식 배포판 정보. 설치 권한은 로컬 명령에만 둔다."""
from __future__ import annotations

import asyncio
import http.client
import json
import re
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

from anyio import to_thread

ROOT = Path(__file__).resolve().parents[1]
CURRENT = (ROOT / "VERSION").read_text("ascii").strip()
PACKAGED = (ROOT / "RELEASE.json").is_file() and not (ROOT / ".git").exists()
API = "https://api.github.com/repos/movingwoo/wterm/releases/latest"
DOWNLOAD = "https://github.com/movingwoo/wterm/releases/download"
_HOSTS = {"api.github.com", "github.com", "release-assets.githubusercontent.com",
          "objects.githubusercontent.com"}


class UpdateError(Exception):
    pass


def version(value: str) -> tuple[int, ...]:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,9}(?:\.[0-9]{1,9}){2}", value):
        raise UpdateError("올바른 W-Term 버전이 아닙니다.")
    return tuple(map(int, value.split(".")))


def _check_url(url):
    target = urlsplit(url)
    if target.scheme != "https" or target.netloc not in _HOSTS:
        raise UpdateError("허용되지 않은 배포 주소입니다.")


class _Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url: str, limit: int, timeout: int = 6) -> bytes:
    _check_url(url)
    request = urllib.request.Request(url, headers={"User-Agent": "W-Term-Updater"})
    try:
        with urllib.request.build_opener(_Redirect()).open(request, timeout=timeout) as response:
            data = response.read(limit + 1)
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise UpdateError("GitHub 배포 파일을 가져올 수 없습니다. 네트워크와 배포 상태를 확인하세요.") from exc
    if len(data) > limit:
        raise UpdateError("배포 파일이 허용 크기를 초과했습니다.")
    return data


def latest_release() -> dict:
    try:
        release = json.loads(download(API, 1024 * 1024))
    except (ValueError, RecursionError) as exc:
        raise UpdateError("GitHub 배포 정보를 읽지 못했습니다.") from exc
    if (not isinstance(release, dict) or release.get("draft") is not False
            or release.get("prerelease") is not False or not isinstance(release.get("tag_name"), str)
            or not release["tag_name"].startswith("v") or not isinstance(release.get("assets"), list)):
        raise UpdateError("정식 배포 정보를 확인할 수 없습니다.")
    latest = release["tag_name"][1:]
    version(latest)
    assets = {}
    for asset in release["assets"]:
        if not isinstance(asset, dict) or not isinstance(asset.get("name"), str) or asset["name"] in assets:
            raise UpdateError("배포 파일 목록을 확인할 수 없습니다.")
        assets[asset["name"]] = asset.get("digest")
    if "SHA256SUMS" not in assets:
        raise UpdateError("체크섬이 없는 배포판입니다.")
    return {"version": latest, "assets": assets}


class UpdateChecker:
    """브라우저 간 조회를 합치고 실패 시에도 재시도 간격을 둔다."""

    def __init__(self):
        self._lock = asyncio.Lock()
        self._checked = None
        self._latest = None
        self._error = None

    async def check(self, *, automatic=False):
        async with self._lock:
            interval = 86400 if automatic and not self._error else 60
            if self._checked is None or time.monotonic() - self._checked >= interval:
                try:
                    self._latest = (await to_thread.run_sync(latest_release))["version"]
                    self._error = None
                except UpdateError as exc:
                    self._error = str(exc)
                self._checked = time.monotonic()
        return self.status()

    def status(self):
        return {
            "current": CURRENT,
            "packaged": PACKAGED,
            "latest": self._latest,
            "available": bool(self._latest and version(self._latest) > version(CURRENT)),
            "error": self._error,
        }
