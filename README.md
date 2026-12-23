# W-Term

브라우저에서 로컬 셸과 원격 SSH 터미널을 열고 SFTP로 파일을 주고받는 개인용 웹 터미널입니다.
자주 쓰는 연결을 저장해 두면 목록에서 한 번에 열 수 있습니다.

## 설치

macOS 또는 Linux에서 Git과 [uv](https://docs.astral.sh/uv/getting-started/installation/)를 준비하세요.
SSH 터미널을 쓰려면 W-Term을 설치할 컴퓨터에 OpenSSH 클라이언트도 필요합니다.

```bash
git clone https://github.com/movingwoo/wterm.git
cd wterm
uv venv --python 3.10 .venv
uv pip install --python .venv/bin/python -r requirements.txt
```

처음 한 번만 아래 명령으로 로그인 비밀번호를 설정하세요. 비밀번호를 입력해도 화면에 표시되지 않습니다.
기존 `projects.json`은 덮어쓰지 않습니다.

```bash
.venv/bin/python - <<'PY'
import json, os
from getpass import getpass
from argon2 import PasswordHasher

password = getpass("W-Term 비밀번호: ")
if not password or password != getpass("한 번 더 입력: "):
    raise SystemExit("비밀번호가 비어 있거나 일치하지 않습니다. 다시 설정하세요.")
os.umask(0o077)
with open("projects.json", "x") as config:
    json.dump({"password_hash": PasswordHasher().hash(password)}, config, indent=2)
PY
```

## 사용법

1. 일반 사용자로 `./start.sh`를 실행하고 같은 컴퓨터에서 [http://127.0.0.1:8877](http://127.0.0.1:8877)을 열어 로그인하세요.
2. **연결 추가**에서 **로컬 셸**을 고르고 이름을 입력해 **저장**하세요. 목록에서 이름을 누르면 홈 폴더에서 셸이 열립니다.
3. 원격 작업은 **연결 추가**에서 **SSH** 또는 **SFTP**를 고르고 호스트와 원격 사용자를 입력해 저장하세요. 첫 접속 시 [서버 지문](docs/connections.md#첫-접속과-서버-지문)을 확인하세요.

셸 탭을 닫아도 기본 60초 안에 다시 열면 작업을 이어갈 수 있습니다.
셸 하나를 끝내려면 연결 옆 `⋯` 메뉴에서 **세션 종료**를 선택하세요. 서버 전체를 종료할 때는 `./stop.sh`를 실행하세요.

**다른 기기에서 사용하려면** W-Term은 로컬 주소에 두고 [앞단 웹서버에서 HTTPS를 설정](docs/reverse-proxy.md)하세요.
W-Term은 실행 계정의 권한으로 명령을 실행합니다. 내부망이나 VPN에서만 접속하세요.

[연결과 파일 전송](docs/connections.md) · [전체 문서](docs/README.md)
