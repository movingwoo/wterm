# 서버 설정과 로그인

[전체 문서](README.md) · [처음 설치](../README.md#설치) · [운영 명령](operations.md)

저장소 루트의 `projects.json`에서 W-Term 자체의 접속 주소, 로그인, 셸 유지 시간을 설정합니다.
SSH·SFTP 서버와 연결은 [브라우저에서 추가](connections.md)합니다. 저장한 연결은
`data/connections.sqlite3`에 있으므로 `projects.json`에 다시 적을 필요가 없습니다.

## 로그인 비밀번호 변경

[처음 설치](../README.md#설치)할 때 만든 로그인 비밀번호는 W-Term 접속에 사용합니다.
아이디 입력은 없습니다. 원격 SSH·SFTP 비밀번호와는 별개입니다.

1. W-Term을 실행하는 계정으로 저장소 루트에서 아래 명령을 실행합니다.
2. 출력된 `$argon2id$`로 시작하는 문자열 전체를 `projects.json`의 `password_hash` 값으로 넣습니다.
   JSON 문자열의 큰따옴표는 유지합니다. 해시도 비공개로 관리하세요.
3. `chmod 600 projects.json`으로 파일 권한을 제한한 뒤 [서버를 재시작](operations.md#시작과-종료)합니다.
   열린 셸과 파일 전송이 종료되고 모든 기기에서 다시 로그인해야 합니다.

```bash
.venv/bin/python - <<'PY'
from getpass import getpass
from argon2 import PasswordHasher

password = getpass("새 비밀번호: ")
if not password or password != getpass("한 번 더 입력: "):
    raise SystemExit("비밀번호가 비어 있거나 일치하지 않습니다. 다시 설정하세요.")
print(PasswordHasher().hash(password))
PY
```

## 서버 설정

아래 표는 필드를 생략했을 때의 동작입니다. [첫 설치 명령](../README.md#설치)은
`password_hash`를 설정하고 다른 필드는 기본값을 사용합니다. JSON의 숫자에는 따옴표를 붙이지 마세요.

| 필드 | 기본값 | 용도 |
| --- | --- | --- |
| `host` | `"127.0.0.1"` | HTTP 요청을 수신할 주소입니다. 원격 접속은 [리버스 프록시](reverse-proxy.md)를 사용합니다. |
| `port` | `8877` | TCP 포트. 1~65535 사이의 정수입니다. |
| `password_hash` | `null` | Argon2id 해시. 생략하거나 `null`로 두면 로그인이 꺼집니다. |
| `grace_seconds` | `60` | 터미널 연결이 끊긴 뒤 셸을 유지하는 시간. 0~86400초입니다. |
| `idle_seconds` | `0` | 입력과 출력이 모두 없는 셸을 종료하는 시간. 0은 끔, 최댓값은 31536000초입니다. |
| `projects` | `[]` | 설정 파일로 정의하는 기존 프로젝트 목록입니다. |
| `uds` | 없음 | 리버스 프록시용 유닉스 도메인 소켓 경로. 지정하면 TCP 포트를 열지 않습니다. |
| `allowed_origins` | `[]` | 기본값은 요청의 `Host`와 브라우저 출처의 호스트·포트를 대조합니다. HTTPS에서는 출처도 HTTPS여야 합니다. |
| `allow_insecure_tcp` | `false` | `true`면 루프백 외부에서도 평문 HTTP 수신을 허용합니다. 운영 환경에서는 기본값을 유지하세요. |

예를 들어 브라우저를 닫은 뒤 5분간 셸을 유지하려면 기존 파일의 마지막 항목 뒤에 쉼표를 붙이고
`"grace_seconds": 300`을 추가합니다. 설정 변경은 재시작 후 적용됩니다.
유휴 제한도 켜 두었다면 두 조건 중 먼저 충족되는 시점에 셸이 종료됩니다.
출력이 계속되는 작업에는 유휴 제한이 적용되지 않습니다.

## 프록시와 Origin

HTTPS와 WSS는 [앞단 웹서버](reverse-proxy.md)에서 처리합니다.
이전 자체 HTTPS 설정이 남아 있으면 [전환 절차](reverse-proxy.md#기존-자체-https에서-전환)를 따르세요.
가능하면 원래 `Host` 헤더를 보존하고 `allowed_origins`는 비워 둡니다.
프록시가 `Host`를 바꿀 때만 브라우저에서 접속하는 전체 출처를
`"allowed_origins": ["https://wterm.example.com:8443"]`처럼 명시합니다.

목록을 지정하면 목록에 있는 출처만 허용합니다. 경로, 끝의 `/`, 쿼리, 프래그먼트는 넣을 수 없습니다.
출처가 없는 변경 요청과 WebSocket 요청은 항상 거부합니다.

## 기존 프로젝트

이미 `projects`를 사용한다면 사이드바의 **기존 프로젝트**에서 그대로 열 수 있습니다.
설정 파일의 항목이 저장한 연결로 자동 복사되지는 않습니다.
[projects.example.json](../projects.example.json)은 로컬·원격 항목의 형식을 보여 주는 예시입니다.
샘플 경로와 호스트를 포함하며 로그인이 꺼져 있으므로 운영 설정에 덮어쓰지 마세요.

- `name`은 비어 있지 않은 고유한 이름, `path`는 시작 폴더입니다. 로컬은 절대 경로를 권장합니다.
  시작할 때 존재하지 않는 로컬 폴더는 경고 후 목록에서 빠집니다.
- `ssh`에 `user@host` 또는 SSH 별칭을 지정하면 원격 프로젝트입니다. `path`는 원격 경로입니다.
- `env`에는 셸에 전달할 환경변수를 문자열로 지정합니다. 예를 들어 `{"LANG": "en_US.UTF-8"}`입니다.
  변수명은 POSIX 형식을 따르고 `TERM`은 W-Term이 지정합니다.
- 이전 설정의 `args`는 형식만 검증합니다. `args`와 `env`는 목록 응답과 감사 로그에 포함되지 않지만
  설정 파일에는 평문으로 남습니다.
