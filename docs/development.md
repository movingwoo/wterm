# 개발과 검증

[전체 문서](README.md) · [개발 규칙](../AGENTS.md) · [출시 전 점검표](release-checklist.md)

## 코드 구조

| 영역 | 담당 파일 |
| --- | --- |
| 서비스 설정, HTTP·WebSocket 경로, 프록시 요청 판별, 프로세스 잠금 | [config.py](../server/config.py) · [main.py](../server/main.py) |
| 로그인 토큰, 소켓 접근 회수, 감사 기록 | [auth.py](../server/auth.py) · [audit.py](../server/audit.py) |
| 저장한 서버와 연결, 상태 전파 | [connections.py](../server/connections.py) · [project_status.py](../server/project_status.py) |
| 로컬·SSH 셸의 PTY, 재접속, 출력과 종료 | [session.py](../server/session.py) |
| 파일 탭, 전송, 호스트 키 검증 | [sftp.py](../server/sftp.py) · [host_keys.py](../server/host_keys.py) |
| 탭과 분할 창, 입력, 목록과 편집 화면 | [app.js](../static/app.js) · [modules](../static/modules/) · [style.css](../static/style.css) |

프런트엔드는 빌드 없이 ES 모듈을 제공합니다. xterm.js와 애드온은
[저장소에 포함된 버전](../THIRD_PARTY_NOTICES.md)을 사용합니다.
세션 잠금과 WebSocket 쓰기 순서 등 구현 시 지켜야 할 사항은 [AGENTS.md](../AGENTS.md)에 있습니다.

## 브라우저 API

로그인이 켜져 있으면 브라우저는 로그인 후 받은 쿠키를 사용합니다. 모든 변경 요청과
WebSocket은 [Origin 검사](configuration.md#프록시와-origin)를 거칩니다.

| 경로 | 동작 |
| --- | --- |
| `POST /api/login`, `POST /api/logout` | 비밀번호로 로그인하거나 현재 브라우저의 토큰을 폐기합니다. |
| `GET /api/servers` | 서버 목록을 반환합니다. |
| `GET /api/connections` | 서버, 연결과 실행 상태를 반환합니다. |
| `GET /api/projects` | 기존 프로젝트와 셸 실행 상태를 반환합니다. |
| `POST /api/servers`, `POST /api/connections` | 새 항목을 등록합니다. |
| `/api/servers/{id}`, `/api/connections/{id}` | `PUT`으로 전체 항목을 수정하고 `DELETE`로 삭제합니다. |
| `POST /api/session/end?project={id}` | 실행 중인 셸을 종료합니다. 저장한 연결은 유지합니다. |
| `WS /api/projects/ws` | 기존 프로젝트, 서버, 연결의 초기 목록과 이후 변경된 전체 목록을 보냅니다. |
| `WS /ws/{id}` | 로컬 또는 SSH 셸에 다시 연결합니다. 실행 중인 셸이 없으면 시작합니다. |
| `WS /api/sftp/ws?project={id}` | 파일 탭 하나의 SFTP 연결과 전송을 담당합니다. |

`POST /api/connections`에서 새 서버와 연결을 함께 등록하는 요청 본문 예시입니다.
두 항목을 한 트랜잭션에 저장합니다. 기존 서버는 `server` 대신 `server_id`로 참조합니다.

```json
{
  "name": "개발 터미널",
  "method": "ssh",
  "path": "~/workspace",
  "server": { "name": "개발 서버", "host": "devbox", "auth": "auto" }
}
```

- `method`는 `ssh`, `sftp`, `shell` 중 하나입니다. 로컬 셸에는 서버를 지정하지 않습니다.
  `start`는 허용하지 않습니다. 이름을 바꾸어도 ID는 유지됩니다.
- 셸 연결과 종료에는 저장한 연결 ID 또는 기존 프로젝트 이름을 씁니다. 기본값은 `agent=shell`이며
  기존 `shell=1` 주소도 동작합니다. 터미널은 `mode=attach`만 지원합니다.
- 터미널 입력과 크기 변경은 JSON 텍스트, PTY 출력은 바이너리, 상태와 종료 알림은 JSON 텍스트입니다.
  종료 코드 `4000`은 다른 클라이언트 접속, `4400`은 잘못된 방식이나 모드, `4401`은 인증 필요,
  `4404`는 알 수 없는 대상, `4408`은 유휴 종료, `4409`는 명시적 종료를 뜻합니다.
  Origin 거부는 WebSocket이 열리기 전에 HTTP 403으로 처리합니다.

## 기본 검사

[설치](../README.md#설치)에서 만든 가상환경을 사용합니다. 운영 설정이 없어도 테스트할 수 있습니다.
일반 사용자 계정과 Node.js가 필요합니다. SSH 통합 검사에는 `sshd`, `ssh`, `ssh-keygen`,
`ssh-agent`, `ssh-add`를 준비하세요. pytest는 저장소 사본에 임시 설정과 키를 만들고
루프백에서 W-Term과 테스트용 SSH 서버를 실행합니다.

```bash
uv pip install --python .venv/bin/python -r requirements.txt -r requirements-dev.txt
.venv/bin/python -m pytest
.venv/bin/python -m py_compile server/*.py
(for file in static/app.js static/modules/*.js; do node --check "$file" || exit 1; done)
git diff --check
```

[GitHub Actions](../.github/workflows/ci.yml)는 PR과 `main` 푸시에서 정적 검사,
macOS·Ubuntu의 Python 3.10 테스트, Ubuntu의 systemd 설치·재기동·제거 검사를 실행합니다.

## 브라우저 검사

기본 검사 환경에 npm으로 Playwright를 추가합니다. 저장한 연결, 한글 입력, 파일 전송,
인증 만료를 Chromium·WebKit·Firefox로 확인합니다. 실행 파일을 직접 지정하려면
해당 엔진을 실행할 때 `BROWSER_PATH`에 경로를 지정하세요.

```bash
npm install --prefix run/browser-tools --no-audit --no-fund playwright@1.63.0
run/browser-tools/node_modules/.bin/playwright install chromium webkit firefox
export NODE_PATH="$PWD/run/browser-tools/node_modules"
(
  for engine in chromium webkit firefox; do
    BROWSER="$engine" .venv/bin/python -m pytest -q -s tests/browser/check.py || exit 1
  done
)
```

실제 기기에서 확인할 입력과 화면 동작은 [출시 전 점검표](release-checklist.md)에 있습니다.
이전 측정 결과는 [브라우저 검증 기록](verification.md)과 [SSH·SFTP 전송 실험](ssh-sftp-experiment.md)을 참고하세요.
