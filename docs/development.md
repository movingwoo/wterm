# 개발과 검증

[전체 문서](README.md) · [개발 규칙](../AGENTS.md) · [출시 전 점검표](release-checklist.md)

## 코드 구조

| 영역 | 담당 파일 |
| --- | --- |
| 설치와 로그인 비밀번호 설정 | [install.sh](../install.sh) · [setup_password.py](../scripts/setup_password.py) |
| 운영체제별 압축 파일과 체크섬 생성 | [VERSION](../VERSION) · [package_release.py](../scripts/package_release.py) |
| 서비스 설정, HTTP·WebSocket 경로, 프록시 요청 판별, 프로세스 잠금 | [config.py](../server/config.py) · [main.py](../server/main.py) |
| 로그인 토큰, 소켓 접근 회수, 감사 기록 | [auth.py](../server/auth.py) · [audit.py](../server/audit.py) |
| 저장한 서버와 연결, 상태 전파 | [connections.py](../server/connections.py) · [project_status.py](../server/project_status.py) |
| 로컬·SSH 셸의 PTY, 재접속, 출력과 종료 | [session.py](../server/session.py) |
| 터미널 창 배치와 탭 이동 | [pane-layout.js](../static/modules/pane-layout.js) · [pane-dock.js](../static/modules/pane-dock.js) |
| 파일 탭, 전송, 호스트 키 검증 | [sftp.py](../server/sftp.py) · [host_keys.py](../server/host_keys.py) |
| 이미지 접근 범위, 파일 검사, 링크와 뷰어 | [images.py](../server/images.py) · [image_files.py](../server/image_files.py) · [image-link.js](../static/modules/image-link.js) · [image-channel.js](../static/modules/image-channel.js) · [image-viewer.js](../static/modules/image-viewer.js) |
| 파일 탭 연결, 목록, 전송 대기열, 대화상자 | [sftp.js](../static/modules/sftp.js) · [sftp-list.js](../static/modules/sftp-list.js) · [sftp-transfer.js](../static/modules/sftp-transfer.js) · [sftp-ui.js](../static/modules/sftp-ui.js) |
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
| `GET /api/connections` | `servers`와 `connections` 배열을 반환합니다. 각 연결의 `live`는 실행 여부이며 실행 중인 셸이 있으면 `shells`에 `{id, number}`를 표시 번호순으로 담습니다. |
| `GET /api/projects` | 기존 프로젝트와 셸 실행 상태를 반환합니다. |
| `GET /api/updates` | 현재 버전, 배포판 여부, 최근 확인 결과와 실행 중인 셸·파일 연결 수를 반환합니다. 외부 요청은 없습니다. |
| `POST /api/updates/check` | 정식 배포판을 확인합니다. 자동 확인에는 `?auto=1`을 붙입니다. 설치는 로컬 명령으로만 실행합니다. |
| `POST /api/servers`, `POST /api/connections` | 새 항목을 등록합니다. |
| `/api/servers/{id}`, `/api/connections/{id}` | `PUT`으로 전체 항목을 수정하고 `DELETE`로 삭제합니다. |
| `PUT /api/connections/{id}/order` | `{"before":"다른 연결 ID"}`로 해당 연결 바로 앞에 옮깁니다. `{"before":null}`은 맨 끝입니다. |
| `POST /api/session/end?project={id}&session={shell.id}` | 해당 ID의 셸만 종료합니다. 이미 종료됐으면 `ended: false`를 반환합니다. `session`을 생략하면 기본 셸을 종료합니다. |
| `WS /api/projects/ws` | 기존 프로젝트, 서버, 연결의 초기 목록과 이후 변경된 전체 목록을 보냅니다. |
| `WS /ws/{id}` | 기본 셸(1번)에 다시 연결합니다. 기본 셸이 없으면 시작합니다. |
| `WS /ws/{id}?session=new` | 저장한 로컬 셸 또는 SSH 연결에 새 셸을 추가합니다. 첫 `status`의 `shell`에 ID와 표시 번호를 받습니다. |
| `WS /ws/{id}?session={shell.id}` | 해당 연결에서 실행 중인 셸에만 다시 연결합니다. 이미 끝났으면 4404로 닫습니다. |
| `WS /api/sftp/ws?project={id}` | 파일 탭 하나의 SFTP 연결과 전송을 담당합니다. |
| `WS /api/images/ws` | 원본 셸 또는 파일 탭 하나에 연결된 이미지 읽기 요청을 처리합니다. |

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
- 저장한 연결의 기본 셸과 추가 셸 모두 기동할 때 UUIDv4를 발급합니다. 첫 `status`와
  연결 목록의 `id`는 하이픈 없는 소문자 16진수 32자리입니다. 탭 선택, 재접속, 종료,
  주소 복원(`#<연결 ID>/shell/<셸 ID>`)에 씁니다. 서버는 잠금을 얻은 뒤에도 ID를 확인합니다.
- `number`는 화면에 표시할 번호입니다. 기본 셸은 1, 추가 셸은 연결별로 2부터 가장 작은
  빈 번호를 받습니다. 유예 중인 셸도 번호를 유지합니다. SFTP 탭은 브라우저에서
  번호를 구분하며 각 탭이 자체 소켓을 사용합니다.
- 구버전의 `status.session`과 목록의 `sessions`에는 기존 발급 번호를 유지합니다.
  숫자 선택자는 이 발급 번호로만 해석하며 1번도 명시하면 실행 중일 때만 연결합니다.
  추가 셸 기동 전에 SQLite의 `shell_counters`에 마지막 발급 번호를 저장합니다.
  저장에 실패하면 셸을 열지 않고, 서버 재시작이나 백업 복구 후에도 발급 번호를 재사용하지 않습니다.
- 터미널 입력과 크기 변경은 JSON 텍스트, PTY 출력은 바이너리, 상태와 종료 알림은 JSON 텍스트입니다.
  종료 코드 `4000`은 다른 클라이언트 접속, `4400`은 잘못된 방식이나 모드, `4401`은 인증 필요,
  `4404`는 알 수 없는 대상, `4408`은 유휴 종료, `4409`는 명시적 종료를 뜻합니다.
  Origin 거부는 WebSocket이 열리기 전에 HTTP 403으로 처리합니다.

### SFTP 요청과 응답

파일 탭마다 `/api/sftp/ws` 소켓 하나가 현재 원격 경로와 전송 상태를 유지합니다. 브라우저가
이전 응답을 받은 뒤 다음 요청을 보냅니다. 재접속한 소켓에서 이전 작업을 이어가지 않습니다.

| 요청 | 처리 방식 |
| --- | --- |
| `list`, `cd` | 최초 연결과 같은 `list` 응답입니다. `scandir` 결과의 `mtime`은 초 단위이고 `permissions`는 정수입니다. `owner`에는 이름 또는 UID 문자열을 넣습니다. 없는 속성은 `null`입니다. |
| `put`, 바이너리 청크, `finish` | 같은 폴더에 임시 파일을 만듭니다. 충돌하면 `exists`를 반환합니다. 사용자가 승인한 파일만 `overwrite: true`로 다시 요청해 완료 시 원자적으로 교체합니다. |
| `get`, `next` | 파일 크기 응답 이후 `next`마다 최대 128 KiB 또는 `done`을 받습니다. 전송 취소 시 `cancel` 응답까지 기다립니다. |
| `mkdir`, `rename` | 현재 폴더 안의 `name` 하나만 지정합니다. 이름 변경의 `new_name`도 단일 이름이며 덮어쓰지 않습니다. |
| `delete` | `name`, `directory`, `confirm: true`를 보냅니다. 서버에서 종류를 재확인한 뒤 일반 파일 하나 또는 빈 폴더 하나만 삭제합니다. |
| `chmod` | `name`과 0~511의 정수 `mode`를 받습니다. 기존 특수 비트를 보존하고 링크를 따라가지 않는 권한 변경만 요청합니다. |

`cd`는 기존 폴더 항목의 `name` 또는 직접 입력한 `path` 중 하나를 받습니다.
`path`만 여러 경로 요소를 허용하며 원격 목록 조회에 성공한 뒤 현재 경로를 바꿉니다.
파일을 변경하거나 전송을 시작하기 전에 현재 폴더의 실제 경로를 재확인합니다.
경로가 달라지면 `directory-changed`로 중단합니다. 업로드의 최종 교체와 임시 파일 정리에도 같은 검사를 적용합니다.

변경 요청에는 `done` 또는 오류 코드가 담긴 `error`로 응답합니다. 여러 항목을 처리할 때는
각 실패를 기록하고 마지막에 한 번 목록을 갱신합니다. 파일 이름과 내용은 감사 로그에 남기지 않습니다.

### 이미지 요청과 응답

터미널의 첫 `status`와 파일 탭의 첫 `list`에 해당 소켓에서만 유효한 `image_source`가 포함됩니다.
이미지를 처음 열 때 전용 소켓을 연결하고 `{"source":"…","path":"/work/result.png","reuse":[]}`를 보냅니다.
`reuse`에는 같은 페이지에 열린 파일 탭들의 `image_source`를 보냅니다. 서버는 로그인 토큰과
기존 소켓의 접속 정보를 대조합니다. 셸의 설정을 편집해도 실행 중인 셸의 시작 폴더와 접속 정보를 사용합니다.
로컬 셸은 기동 시 실제 경로와 디렉터리의 장치·아이노드 번호를 기록하고, 읽기 전에 열린 폴더와 대조합니다.
SSH 셸은 시작 경로를 그대로 사용하며 상대 경로에만 해당 세션에서 처음 확인한 SFTP 홈을 붙입니다.
원격 파일의 실제 경로가 요청 경로와 다르면 읽지 않습니다. 파일 탭은 첫 목록의 실제 폴더를 기준으로 삼습니다.

각 요청은 이미지 원본을 담은 바이너리 메시지 하나 또는 `{"type":"error","code":"…"}`로 끝납니다.
Uvicorn의 `websockets-sansio` 핸드셰이크에서 이미지 경로만 압축 협상을 생략합니다.
터미널은 기존 압축을 유지하고 이미지 전송 중 이벤트 루프에서 원본을 다시 압축하지 않습니다.
새 SFTP 접속이 필요하면 파일 탭과 같은 지문 확인과 인증 절차를 거칩니다. 원본 소켓이 닫히면
해당 ID를 폐기하고 진행 중인 이미지 읽기를 취소한 뒤 전용 연결을 닫습니다.
빌린 파일 탭 연결은 유지하고, SFTP 채널이 종료되면 재사용 대상에서 제외합니다.
이미지 경로와 ID는 브라우저 주소나 상태 목록에 넣지 않습니다.

xterm.js 6.0의 OSC 8 셀 조회는 `image-link.js`에 모았습니다. 터치에서 마우스 호버 없이
대상을 찾고 클릭이 PTY로 전달되기 전에 처리하기 위해 내부 API를 사용합니다.
xterm.js를 업데이트할 때 [이미지 브라우저 검사](../tests/browser/images.cjs)로 확인하세요.

## 기본 검사

테스트와 개발 의존성 목록은 Git 저장소에만 있습니다. 일반 사용자로 저장소 루트에서 실행하세요.
[설치](../README.md#설치)에서 만든 가상환경을 사용하거나, `.venv`가 없으면
`uv venv --python 3.10 .venv`로 만드세요. 운영 설정 없이도 테스트할 수 있습니다.

`uv`와 Node.js가 필요합니다. SSH 통합 검사에는 `sshd`, `ssh`, `ssh-keygen`,
`ssh-agent`, `ssh-add`를 준비하세요. pytest는 저장소 사본에 임시 설정과 키를 만들고
루프백에서 W-Term과 테스트용 SSH 서버를 실행합니다.
기존 가상환경에서 `import ssl`이 실패하면 [실행 환경 점검](operations.md#증상별-점검)부터 진행하세요.

```bash
uv pip install --python .venv/bin/python -r requirements.txt -r requirements-dev.txt
.venv/bin/python -m pytest
.venv/bin/python -m py_compile server/*.py scripts/*.py
(for file in install.sh start.sh stop.sh update.sh scripts/*.sh; do bash -n "$file" || exit 1; done)
(for file in static/app.js static/modules/*.js; do node --check "$file" || exit 1; done)
git diff --check
```

## 배포 파일 생성과 설치 검사

저장소 루트의 [VERSION](../VERSION)에 `v` 접두사 없이 `X.Y.Z` 형식으로 버전을 적습니다.
배포 파일명은 이 값으로 정해집니다. [설치 안내](../README.md#설치)는 `SHA256SUMS`에서 파일명을 읽습니다.
새 서버 모듈이나 정적 파일을 추가하면 [배포 목록](../scripts/package_release.py)도 갱신하세요.
배포판마다 생성되는 `RELEASE.json`에 배포 파일별 SHA-256을 기록합니다.
최상위 파일을 추가할 때는 [업데이터](../scripts/update.py)의 허용 경로도 확인하세요.

```bash
.venv/bin/python scripts/package_release.py
WTERM_RELEASE_DIR=dist .venv/bin/python -m pytest tests/check_install.py
```

`dist/`에 Linux용 `.tar.gz`, macOS용 `.zip`, 두 파일의 `SHA256SUMS`가 생성됩니다.
생성기는 현재 작업 폴더의 파일을 사용하므로 게시할 파일은 [릴리즈 절차](release-checklist.md#릴리즈-절차)에 따라
병합된 커밋의 CI에서 받으세요. 압축 파일에는 공통 실행 파일, 해당 운영체제의 서비스 설치 스크립트,
설정 예시, 사용 문서, 라이선스와 고지가 들어갑니다.

설치 검사는 기본 pytest 실행에 포함되지 않습니다. [설치 검사](../tests/check_install.py)는 두 체크섬을
확인하고 현재 운영체제의 압축 파일과 저장소 사본에서 각각 `uv`로 가상환경을 만듭니다.
가상 터미널에서 비밀번호를 입력한 뒤 로그인, 재설치 시 설정 보존, 비밀번호 변경 후 로그인을 확인합니다.
감시자가 없는 환경에서는 임시 설치본을 기동해 버전 교체, HTTP 응답과 백업 복구도 검사합니다.
CI에서 받은 파일을 검사하려면 생성 명령을 건너뛰고 `WTERM_RELEASE_DIR`에 두 압축 파일과
`SHA256SUMS`가 있는 폴더를 지정하세요. 이 변수를 생략하면 임시 폴더에 압축 파일을 새로 만듭니다.

[GitHub Actions](../.github/workflows/ci.yml)는 PR과 `main` 푸시에서 정적 검사 후 Ubuntu에서
두 압축 파일과 체크섬을 한 번 생성해 `wterm-installers`로 보관합니다. Ubuntu와 macOS에서
이 파일로 설치 검사와 Python 3.10 테스트를 진행합니다. 별도 Ubuntu 작업에서는 Linux 압축 파일을
공백이 있는 경로에 풀고 Python 3.13으로 systemd 등록, 기동, 비정상 종료 후 복구, 정상 종료와 제거를 확인합니다.

## 브라우저 검사

기본 검사 환경에 npm으로 Playwright를 추가합니다. 저장한 연결과 순서 변경, 한글 입력,
전체 화면 터미널 복사와 붙여넣기, [원격 파일 관리와 다중 전송](../tests/browser/sftp.cjs), 업데이트 알림과 인증 만료를
Chromium·WebKit·Firefox로 확인합니다. 실행 파일을 직접 지정하려면
해당 엔진을 실행할 때 `BROWSER_PATH`에 경로를 지정하세요.
[화면 분할 검사](../tests/browser/panes.cjs)는 파일 전송 중 탭을 옮기고 원격 파일과 원본을 비교합니다.
태블릿에서는 두 창 제한, 키 바 입력 대상, 화면 회전과 연결 유지를 확인합니다.
키 바가 나타나거나 사라져도 누른 행과 열이 터미널에 전달되고 SFTP에서 누른 파일이 선택되는지 검사합니다.
세 엔진에서 터치와 마우스를 사용하며 Chromium에서는 펜 입력도 확인합니다.
경계선은 Chromium에서 터치 입력으로, WebKit과 Firefox에서 마우스로 끕니다.
[스크롤백 검사](../tests/browser/scrollback.cjs)는 터치 이동 후 버퍼 위치와 검색 결과의 실제 배경색을 확인합니다.
스와이프는 Chromium에서 브라우저 입력으로, WebKit과 Firefox에서는 합성 DOM 이벤트로 재현합니다.
화면 키보드가 열린 상황은 `visualViewport`의 높이와 위쪽 위치를 바꿔 재현합니다.
키 바와 마지막 행이 보이고, 페이지 확대 중에는 행 수가 유지되며 키보드를 닫으면 원래 행 수로 돌아오는지 확인합니다.
세션 시작·종료 안내문은 ANSI 16색 중에서 테마별 배경과 구분되는 색을 사용합니다.
검사 중 시스템 테마를 양방향으로 바꾸고, 이미 표시된 안내문과 터미널 배경의 실제 대비가 4.5:1 이상인지 확인합니다.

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
이전 측정 결과는 [설치와 브라우저 검증 기록](verification.md)과 [SSH·SFTP 전송 실험](ssh-sftp-experiment.md)을 참고하세요.
