"""install.sh에서 W-Term 로그인 비밀번호를 설정한다."""
import json
import os
import sys
import warnings
from getpass import GetPassWarning, getpass
from pathlib import Path
from tempfile import NamedTemporaryFile

from argon2 import PasswordHasher

from server.auth import LOGIN_BODY_LIMIT
from server.config import CONFIG_PATH, parse_config


def prompt_password_hash() -> str:
    # getpass가 입력을 숨길 수 없을 때 평문 입력으로 대체하지 않는다.
    warnings.simplefilter("error", GetPassWarning)
    while True:
        password = getpass("W-Term 로그인 비밀번호: ")
        if not password:
            print("비밀번호를 입력하세요.", file=sys.stderr)
            continue
        body = json.dumps({"password": password}, ensure_ascii=False, separators=(",", ":"))
        if len(body.encode("utf-8")) > LOGIN_BODY_LIMIT:
            print("로그인 요청 한도를 초과합니다. 더 짧은 비밀번호를 입력하세요.", file=sys.stderr)
            continue
        if password == getpass("한 번 더 입력: "):
            return PasswordHasher().hash(password)
        print("비밀번호가 일치하지 않습니다. 다시 입력하세요.", file=sys.stderr)


def save_config(raw: dict, original: bytes | None) -> None:
    # 같은 디렉터리에서 권한 600으로 완성한 뒤에만 서버에 보이게 한다.
    temp = NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=CONFIG_PATH.parent, prefix="projects.json.", delete=False
    )
    try:
        with temp:
            json.dump(raw, temp, ensure_ascii=False, indent=2)
            temp.write("\n")
        if original is None:
            # 입력을 기다리는 동안 다른 설치가 만든 설정도 덮어쓰지 않는다.
            os.link(temp.name, CONFIG_PATH)
        elif CONFIG_PATH.is_symlink() or CONFIG_PATH.read_bytes() != original:
            raise FileExistsError("입력 중 projects.json이 변경됐습니다.")
        else:
            os.replace(temp.name, CONFIG_PATH)
    finally:
        Path(temp.name).unlink(missing_ok=True)


def setup_password(change: bool) -> None:
    if CONFIG_PATH.is_symlink() or (CONFIG_PATH.exists() and not CONFIG_PATH.is_file()):
        raise SystemExit("projects.json이 일반 파일인지 확인하세요. 심볼릭 링크는 지원하지 않습니다.")
    original = CONFIG_PATH.read_bytes() if CONFIG_PATH.exists() else None
    raw = json.loads(original.decode("utf-8")) if original is not None else {}
    config = parse_config(raw)
    if original is not None and not change:
        print("기존 projects.json을 유지했습니다.")
        if not config.password_hash:
            print("주의: 로그인이 꺼져 있습니다. ./install.sh --set-password로 설정하세요.")
        else:
            print("비밀번호를 변경하려면 ./install.sh --set-password를 실행하세요.")
        return

    # Config로 변환하면 기본값이 추가되고 일부 기존 프로젝트 필드가 사라진다.
    raw["password_hash"] = prompt_password_hash()
    save_config(raw, original)
    if original is None:
        print("설치를 마쳤습니다. ./start.sh로 서버를 시작하세요.")
        print(f"로그인 주소: http://{config.host}:{config.port}")
    else:
        print("로그인 비밀번호를 변경했습니다. 실행 중인 서버는 작업을 저장한 뒤 재시작하세요.")


if __name__ == "__main__":
    try:
        setup_password(change=sys.argv[1:] == ["--set-password"])
    except GetPassWarning:
        sys.exit("비밀번호를 숨길 수 없습니다. 대화형 터미널에서 실행하세요.")
    except (KeyboardInterrupt, EOFError):
        sys.exit("\n비밀번호 설정을 취소했습니다.")
    except ValueError:
        sys.exit("projects.json 설정을 확인하세요. docs/configuration.md 참고")
    except FileExistsError:
        sys.exit("입력 중 projects.json이 변경됐습니다. 확인 후 다시 실행하세요.")
    except OSError:
        sys.exit("projects.json을 읽거나 저장할 수 없습니다. 파일과 디렉터리 권한을 확인하세요.")
