"""시작 폴더 안의 일반 이미지 파일만 제한된 크기로 읽는다."""
from __future__ import annotations

import os
import posixpath
import stat
import struct
import unicodedata

import asyncssh

MAX_BYTES = 20_000_000
MAX_PIXELS = 24_000_000
EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}


class ImageError(Exception):
    """경로가 들어 있지 않은 오류 코드만 클라이언트에 전달한다."""


def check_path(path):
    # macOS 스크린샷의 좁은 공백(U+202F) 등은 파일명의 일부다. 제어 문자,
    # 방향 제어, 줄·문단 구분자와 잘못된 서로게이트는 여전히 거부한다.
    if (not isinstance(path, str) or not path.startswith("/") or path.startswith("//")
            or any(not c.isprintable() and unicodedata.category(c) != "Zs" for c in path)
            or len(path.encode("utf-8")) > 4096
            or any(part in ("", ".", "..") for part in path[1:].split("/"))):
        raise ImageError("invalid-path")
    if posixpath.splitext(path)[1].lower() not in EXTENSIONS:
        raise ImageError("format")


def _check_root(root, path):
    check_path(path)
    prefix = root.rstrip("/") + "/"
    if not root.startswith("/") or not path.startswith(prefix):
        raise ImageError("outside")


def _check_size(size):
    if not size or size < 0:
        raise ImageError("format")
    if size > MAX_BYTES:
        raise ImageError("large")


def read_local(directory, path):
    # 각 디렉터리를 열린 fd에 상대적으로 따라간다. 검사와 open 사이에 링크로
    # 바뀌어도 바깥 파일을 열지 않으며, FIFO가 들어와도 worker가 멈추지 않는다.
    if directory is None:
        raise ImageError("outside")
    root, original = directory
    _check_root(root, path)
    parts = path[len(root.rstrip("/")) + 1:].split("/")
    flags = os.O_RDONLY | os.O_NOFOLLOW
    parent = os.open(root, flags | os.O_DIRECTORY)
    try:
        if not os.path.samestat(os.fstat(parent), original):
            raise ImageError("outside")
        for part in parts[:-1]:
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=parent)
            os.close(parent)
            parent = child
        fd = os.open(parts[-1], flags | os.O_NONBLOCK, dir_fd=parent)
    finally:
        os.close(parent)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ImageError("not-file")
        _check_size(info.st_size)
        with os.fdopen(fd, "rb", closefd=False) as stream:
            data = stream.read(info.st_size + 1)
        if len(data) != info.st_size:
            raise ImageError("truncated")
        return data
    finally:
        os.close(fd)


async def read_remote(client, root, path):
    _check_root(root, path)
    # realpath는 중간 디렉터리까지 확인한다. 파일 탭의 작업 폴더나 전송 중인
    # 핸들을 건드리지 않고 이 요청만의 읽기 핸들을 연다.
    if await client.realpath(path) != path:
        raise ImageError("outside")
    info = await client.lstat(path)
    if info.type != asyncssh.FILEXFER_TYPE_REGULAR:
        raise ImageError("not-file")
    _check_size(info.size)
    async with client.open(path, "rb") as stream:
        actual = await stream.stat()
        if actual.type != asyncssh.FILEXFER_TYPE_REGULAR or await client.realpath(path) != path:
            raise ImageError("not-file")
        _check_size(actual.size)
        data = await stream.read(actual.size + 1)
        if len(data) != actual.size:
            raise ImageError("truncated")
        return data


def _jpeg_size(data):
    # SOF 앞에는 길이가 가변적인 EXIF, 색상 프로필 등이 올 수 있다.
    pos = 2
    while pos + 4 <= len(data) and data[pos] == 0xff:
        pos += 1
        if data[pos] == 0xff:
            continue
        marker = data[pos]
        pos += 1
        size = int.from_bytes(data[pos:pos + 2], "big")
        if size < 2 or pos + size > len(data) or marker in (0xda, 0xd9):
            break
        if marker in (0xc0, 0xc1, 0xc2) and size >= 8:
            height, width = struct.unpack_from(">HH", data, pos + 3)
            return width, height
        pos += size
    raise ImageError("format")


def _check_dimensions(width, height):
    if not width or not height:
        raise ImageError("format")
    if width * height > MAX_PIXELS:
        raise ImageError("large")


def _gif_size(data):
    def palette_size(flags):
        return 3 * (2 << (flags & 7)) if flags & 0x80 else 0

    width, height, flags = struct.unpack_from("<HHB", data, 6)
    _check_dimensions(width, height)
    pos = 13 + palette_size(flags)
    has_frame = False
    # 디코더에 따라 첫 프레임이 논리 화면을 확장할 수 있다. 색상표와
    # 데이터 블록을 길이대로 건너뛰며 모든 프레임의 위치와 크기를 확인한다.
    while pos < len(data):
        tag = data[pos]
        pos += 1
        if tag == 0x3b and has_frame and pos == len(data):
            return width, height
        if tag == 0x21:
            pos += 1  # 확장 블록 종류
        elif tag == 0x2c and pos + 9 <= len(data):
            left, top, w, h, flags = struct.unpack_from("<HHHHB", data, pos)
            _check_dimensions(w, h)
            if left + w > width or top + h > height:
                raise ImageError("format")
            pos += 9 + palette_size(flags) + 1  # 이미지 설명자, 지역 색상표, LZW 코드 크기
            if pos >= len(data) or not data[pos]:
                raise ImageError("format")
            has_frame = True
        else:
            break
        while pos < len(data) and data[pos]:
            pos += 1 + data[pos]
        pos += 1  # 길이 0인 종료 블록
    raise ImageError("format")


def _dimensions(ext, data):
    if (ext == ".png" and data.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            and data.endswith(b"\0\0\0\0IEND\xaeB\x60\x82") and b"IDAT" in data):
        return struct.unpack_from(">II", data, 16)
    if (ext in (".jpg", ".jpeg") and data.startswith(b"\xff\xd8\xff")
            and b"\xff\xda" in data and b"\xff\xd9" in data):
        return _jpeg_size(data)
    if ext == ".gif" and data.startswith((b"GIF87a", b"GIF89a")):
        return _gif_size(data)
    if (ext == ".webp" and data.startswith(b"RIFF") and data[8:12] == b"WEBP"
            and int.from_bytes(data[4:8], "little") == len(data) - 8
            and 0 < int.from_bytes(data[16:20], "little") <= len(data) - 20):
        kind = data[12:16]
        if kind == b"VP8X":
            return 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
        if kind == b"VP8L" and data[20] == 0x2f:
            packed = int.from_bytes(data[21:25], "little")
            return 1 + (packed & 0x3fff), 1 + ((packed >> 14) & 0x3fff)
        if kind == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
            width, height = struct.unpack_from("<HH", data, 26)
            return width & 0x3fff, height & 0x3fff
    raise ImageError("format")


def check_image(path, data):
    # 서버에서 파일 형식과 크기를 거른 뒤 실제 디코딩은 브라우저에서만 수행한다.
    if len(data) < 30:
        raise ImageError("format")
    _check_dimensions(*_dimensions(posixpath.splitext(path)[1].lower(), data))
