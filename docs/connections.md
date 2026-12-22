# 저장한 연결과 브라우저 검증

## 연결을 여는 방법

**연결 추가**에서 방식을 먼저 고른다. SSH와 SFTP는 서버를 선택하거나 새로 등록한다.
호스트와 원격 사용자명을 입력하고 이름을 비워 두면 서버 이름은 접속 주소로 정해지고
연결 이름에는 SSH 또는 SFTP가 붙는다. 포트와 사용자명을 생략하면 SSH 설정을 따른다.
해당 설정도 없으면 기본 포트 22와 W-Term을 실행하는 계정 이름을 사용한다.
**로컬 셸**은 W-Term 서버에서 서비스 계정으로 열린다. 서버 등록 없이 이름만으로 저장할 수 있다.
시작 폴더에는 절대 경로나 `~/`로 시작하는 경로를 쓴다. 비워 두면 해당 계정의 홈이다.

예를 들어 SSH로 ‘개발 터미널’을 만든 후 **⋯**의 **복제**를 눌러 SFTP ‘개발 파일’로
저장하면 서버와 시작 폴더가 그대로 이어진다. 서버의 주소·계정은 **서버 관리**에서 바꾼다.
열려 있는 세션에는 원래 설정을 유지하고 목록에 ‘다음 접속’을 표시한다.

| 동작 | 결과 |
| --- | --- |
| 저장한 연결 클릭 | 같은 탭이 열려 있으면 그 탭으로 이동한다. 분리된 터미널이 살아 있으면 다시 붙는다. |
| 터미널 탭 닫기 | 기존 유예 시간 동안 프로세스를 유지한다. **⋯**의 **세션 종료**로 즉시 종료할 수 있다. |
| 파일 탭 닫기 | 이 탭의 전송과 SFTP 연결을 정리한다. 다른 기기의 파일 탭은 독립적이다. |
| 연결 삭제 | 사용 중인 터미널을 종료하고 모든 기기에서 해당 파일 탭을 닫아야 한다. |
| 서버 삭제 | 참조하는 연결을 다른 서버로 옮기거나 삭제해야 한다. |
| 기존 프로젝트 열기 | **기존 프로젝트**를 펼친다. 셸은 프로젝트 폴더와 환경변수를 사용한다. 원격 프로젝트에서는 SFTP도 열 수 있다. |

## 첫 접속과 서버 지문

처음 보는 서버라면 접속 대상과 SHA256 지문을 서버 관리자에게 별도로 확인한다.
일치할 때만 SSH 터미널에서는 [OpenSSH의 확인 질문](https://man.openbsd.org/ssh_config#StrictHostKeyChecking)에
`yes`를 입력하고, SFTP 탭에서는 **승인하고 저장**을 누른다. 기본 설정에서는 양쪽 모두
W-Term 계정의 `~/.ssh/known_hosts`를 사용한다. 한쪽에서 승인하면 다른 쪽에서도 재사용한다.
등록한 키가 바뀌면 연결을 차단한다. 서버 교체 여부와 새 지문을 확인한 뒤 관리자가
등록 정보를 갱신해야 한다.

SFTP는 [AsyncSSH의 호스트 키 검증](https://asyncssh.readthedocs.io/en/latest/api.html#asyncssh.SSHClient.validate_host_public_key)을
통과하기 전에 비밀번호를 요청하지 않는다. 처음 본 키는 승인 뒤 저장하고 다시 연결해 검증한다.
SSH 설정에서 별도의 `UserKnownHostsFile`을 지정한 경우 SFTP는 그 파일을 읽기만 한다.
그때는 해당 계정의 SSH에서 먼저 등록한다.

## 로그인과 저장 위치

| 인증 방식 | 동작 |
| --- | --- |
| 자동 (기본) | W-Term 서버의 SSH 설정과 기본 키, 사용 가능한 SSH 에이전트를 먼저 시도한다. 키로 로그인하지 못하고 원격 서버가 허용하면 비밀번호를 묻는다. |
| SSH 키만 | 키로만 로그인한다. 특정 키를 쓸 때는 W-Term 서버의 `~/.ssh` 안에 있는 파일 이름만 적는다. |
| 접속 시 비밀번호 | 키를 건너뛰고 새로 접속할 때 SSH 터미널 또는 SFTP 탭에서 비밀번호를 입력한다. |

- 에이전트는 W-Term 프로세스에서 접근할 수 있어야 한다. 예를 들어 서비스 실행 환경에
  `SSH_AUTH_SOCK`이 있어야 해당 소켓을 사용할 수 있다. 에이전트를 원격에 전달하지 않는다.
  키만 허용하는 서버에는 등록된 사용자 키가 필요하다.
- SSH는 OpenSSH, SFTP는 AsyncSSH를 사용한다. SFTP는 비밀번호 인증과 단일 비밀번호를
  묻는 키보드 대화식 인증을 지원한다. W-Term 계정의 SSH 설정에서 이 두 방식을 모두
  막으면 비밀번호를 묻지 않는다. 자동 모드에서 누락된 키 파일은 건너뛴다.
  원격 셸의 로케일은 UTF-8을 사용한다.
- 기존 전용 CLI 연결은 [DB 업데이트](operations.md#연결-db-업데이트) 시 로컬 셸 또는 SSH로 전환된다.
  연결 이름은 그대로이므로 필요하면 **⋯**에서 편집한다. 이전 대화 링크는 셸에 접속하지 않는다.
- 이전 실험 버전에서 키 파일 이름을 비워 둔 키 방식은 업데이트 후 첫 기동 때
  한 번만 자동으로 전환한다. 지정한 키 파일과 비밀번호 방식, 서버 및 연결 ID는 유지한다.
  이후 선택한 **SSH 키만**은 키 파일 이름을 비워도 그대로 유지한다.
- 단일 사용자용이다. W-Term에 로그인할 수 있는 기기는 같은 목록을 수정할 수 있다.
  내부망·VPN과 HTTPS를 유지한다. 브라우저에 접속 비밀번호를 저장하지 않는다.
- `projects.json`은 서비스 설정과 기존 프로젝트를 담당한다. 새 목록은 서비스 계정이
  소유하는 `data/connections.sqlite3`에 저장한다. 해당 폴더와 백업은 정적 파일 디렉터리
  밖에 두고 Git에서 제외한다. 기존 프로젝트의 자동 이전은 수행하지 않는다.

## API와 동기화

| 경로 | 용도 |
| --- | --- |
| `GET /api/servers` | 서버 목록 |
| `GET /api/connections` | 서버와 연결, 실행 상태 |
| `POST /api/servers`, `POST /api/connections` | 새 항목 등록 |
| `PUT`, `DELETE /api/servers/{id}` 또는 `/api/connections/{id}` | 항목 전체 수정 또는 삭제 |
| `/api/projects/ws` | 모든 구독자에게 기존 프로젝트, 서버, 연결 목록을 함께 전송 |
| `/ws/{id}` | SSH나 로컬 셸에 다시 연결한다. 실행 중인 세션이 없을 때만 시작한다. |
| `POST /api/session/end?project={id}` | 셸을 종료한다. 연결 항목은 유지한다. |
| `/api/sftp/ws?project={id}` | 해당 파일 탭을 위한 전용 소켓 |

터미널 주소와 종료 요청의 `{id}`에는 기존 프로젝트 이름도 사용할 수 있다.
`agent=shell`이 기본값이다. 터미널은 `mode=attach`만 허용하며 `shell=1` 주소도 동작한다.
다른 실행 방식이나 시작 옵션을 요청하면 WebSocket은 `4400`으로 닫힌다.
저장할 때 `method`는 `ssh`·`sftp`·`shell` 중 하나로 지정하고 `start`는 보내지 않는다.

관리 API는 로그인 정책을 따르며 변경 요청과 모든 WebSocket은 Origin도 검사한다.
서버와 연결을 함께 추가하는 요청은 아래 두 항목을 한 트랜잭션에 저장한다.
기존 서버를 쓸 때는 `server` 자리에 `server_id`를 넣는다.

```json
{
  "name": "개발 터미널",
  "method": "ssh",
  "path": "~/workspace",
  "server": { "name": "개발 서버", "host": "devbox", "auth": "auto" }
}
```

연결 ID는 이름 변경과 관계없이 유지된다. SQLite 작업은 별도 스레드에서 실행하고
완료된 변경만 상태 채널로 보낸다. 목록을 받는 동안 원격 SSH 세션을 열지 않는다.
파일 전송 단위와 대용량 다운로드의 브라우저별 제약은 [전송 실험](ssh-sftp-experiment.md)에 있다.

## 한글 입력 문제

[WebKit 274700](https://bugs.webkit.org/show_bug.cgi?id=274700)과
[xterm.js 6084](https://github.com/xtermjs/xterm.js/issues/6084)에 보고된 현상처럼
일부 한글 키보드는 조합 이벤트를 생략하고 textarea의 마지막 음절을 교체한다.
[xterm.js의 교체 입력 처리 제안](https://github.com/xtermjs/xterm.js/pull/5704)도 참고했다.

격리한 Playwright WebKit 26.6에서 `ㅎ`, `하`, `한`, `한ㄱ`, `한그`, `한글`로 값이
바뀌고 각 input 뒤에 키 코드 229가 오는 순서를 합성했다. 일반 입력란의 최종 값은
`한글`이었다. 단독 xterm.js의 `onData`에서는 `ㅎ하한ㄱ그글`이 나왔고 수정 전 W-Term도
같은 중간 글자들을 전송했다. 5.5.0과 [6.0.0](https://github.com/xtermjs/xterm.js/releases/tag/6.0.0)을
각각 Fit·Search 애드온과 비교했다. 두 조합 모두 화면 맞춤과 검색이 동작했으며
같은 합성 입력에서 중복이 재현됐다.

`static/modules/webkit-ime.js`는 WebKit에서 조합 이벤트가 생략된 경로를 처리한다.
마지막 한 글자는 커서 옆에 표시하고, 브라우저가 확정한 부분만 `term.input`으로 전달한다.
일반 조합 이벤트는 기존 xterm.js가 처리한다. 서버에 입력 추적 코드를 넣지 않았다.

iPad Safari의 한국어 두벌식 화면 키보드에서는 `한글`을 입력할 때 자모와 조합 중인
글자가 함께 출력됐다. [iPad의 자모 키 이벤트 사례](https://github.com/ovis-sh/ovis/pull/938)를
참고해 키 코드 229 없이 `keydown`과 `keypress`가 먼저 오는 순서를 합성했다.
이때 xterm.js가 자모를 전송하고 다음 키에서 W-Term이 조합 중인 글자까지 확정했다.
이제 한글 키 이벤트가 xterm.js에 도달하기 전에 전파를 멈추고, 브라우저가 입력란을
편집하도록 기본 동작은 유지한다.

## 검증 결과

2026-12-22에 저장소 사본과 임시 SSH 서버에서 pytest 167개와 브라우저 검사 9개가
통과했다. 브라우저별로 연결과 전송, 한글 입력, 인증 만료를 검사했다.

| 검증 환경 | 관찰 결과 |
| --- | --- |
| macOS 27.3, Python 3.10.11, 루프백 SSH | 별칭·명시적 포트·키 참조, 공유 서버 변경, 두 구독자 갱신, 재시작 후 ID 보존, 삭제 차단 통과 |
| 임시 SSH 에이전트와 호스트 키 | 임시 개인 키 파일을 제거한 뒤 에이전트로 SSH와 SFTP에 접속했다. 양방향 지문 재사용, 승인 취소, 지문 변경 차단을 확인했다. |
| 임시 비밀번호 SFTP 서버 | 자동과 비밀번호 방식으로 두 번씩 접속해 모두 다시 입력했다. 테스트용 비밀번호가 DB와 감사 로그에 없었다. |
| WebKit 26.6 | 입력 후 229, 교체 입력, 삭제 후 삽입, 표준 조합 80건에 화면 키보드 순서 16건을 추가했다. 96건 모두 문장과 Enter가 한 번씩 전달됐다. |
| Chromium 153, Firefox 153 | 표준 조합으로 각 20건 통과. 세 엔진에서 붙여넣기와 검색 단축키도 확인했다. |
| 데스크톱과 모바일 크기의 별도 컨텍스트 | 연결 복제와 동기화, SSH·SFTP 동시 사용, 중복 소켓 방지, 전송, 이름 변경, 세션 종료, 삭제, 재접속과 인증 만료를 확인했다. |

기존 프로젝트와 저장한 연결에서 로컬 셸과 루프백 OpenSSH 셸을 각각 검사했다.
문장에는 `한글 입력`, `값이 있어요`, `한글ABC123`과 받침 이동·조합 중 지우기를 포함했다.
격리 페이지에서 보낸 문자열과 PTY가 받은 문장을 비교했다.

**실기 확인 결과** — MacBook과 iPhone의 Safari에서 기본 한글 입력 검사를 마쳤다.
iPad Safari에서는 수정 후 한국어 두벌식 화면 키보드로 `한글`, `가나`, `하하`를 입력해
세 단어가 모두 정상임을 확인했다. 실제 원격 셸 입력과 네이티브 Termius 비교는
[기기별 체크리스트](release-checklist.md)에 따라 추가로 확인한다.

## 재실행

[설치](../README.md#설치)에서 만든 가상환경을 사용한다. SSH 통합 테스트에는 일반 사용자
계정과 `sshd`, `ssh`, `ssh-keygen`, `ssh-agent`, `ssh-add`가 필요하다.
브라우저 검사는 선택 사항이며 Node.js와 Playwright가 추가로 필요하다. 테스트마다
임시 저장소와 SSH 키를 만들고 종료 시 정리한다.

```bash
~/.local/bin/uv pip install -p .venv/bin/python -r requirements.txt -r requirements-dev.txt
.venv/bin/python -m pytest -q
npm install --prefix run/browser-tools --no-audit --no-fund playwright@1.63.0
run/browser-tools/node_modules/.bin/playwright install chromium webkit firefox
export NODE_PATH="$PWD/run/browser-tools/node_modules"
for engine in chromium webkit firefox; do
  BROWSER="$engine" .venv/bin/python -m pytest -q -s tests/browser/check.py || exit 1
done
```

브라우저 실행 파일을 직접 지정할 때는 `BROWSER_PATH`를 쓴다.
