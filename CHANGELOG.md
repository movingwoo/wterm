# 변경 이력

2.0.2부터 이 문서의 버전별 내용을 [GitHub Releases](https://github.com/movingwoo/wterm/releases) 본문으로 사용합니다.
버전은 [유의적 버전](https://semver.org/lang/ko/) 형식으로 표기합니다.

## [미출시]

## [2.1.0] — 2026-12-31

### 업데이트 전 확인

- W-Term의 라이선스가 MIT에서 [GNU AGPL v3.0](https://github.com/movingwoo/wterm/blob/v2.1.0/LICENSE) (`AGPL-3.0-only`)으로 바뀌었습니다.
  함께 배포하는 [xterm.js와 애드온](https://github.com/movingwoo/wterm/blob/v2.1.0/THIRD_PARTY_NOTICES.md)은 기존 MIT 라이선스를 유지합니다.
- **저장한 SSH·로컬 연결의 이전 셸 주소는 더 이상 유효하지 않습니다.** 업데이트 후 연결 목록에서 셸을 다시 여세요.
  새 주소는 해당 셸이 실행 중이거나 재접속을 기다리는 동안만 유효합니다.
- 업데이트하면 모든 기기의 로그인과 셸, 파일 전송이 종료됩니다. 먼저 작업을 저장하고 전송을 마치세요.

### 이미지 미리보기

- 로컬·SSH 터미널에서 Codex 등의 이미지 파일 링크를 누르거나 SFTP 파일 탭에서
  **미리보기**를 선택하면 [이미지 탭](https://github.com/movingwoo/wterm/blob/v2.1.0/docs/connections.md#이미지-미리보기)이 열립니다.
- 이미지 탭을 터미널 옆에 배치하고 휠이나 두 손가락으로 확대·축소할 수 있습니다.
  시작 폴더 안의 PNG·JPEG·GIF·WebP 파일을 지원합니다. 파일당 최대 20 MB, 2,400만 픽셀이며 원격 이미지에는 SFTP가 필요합니다.

### 세션 번호

- 저장한 SSH·로컬 연결에서 **＋**로 셸을 열면 `#2`부터 가장 작은 빈 번호를 씁니다.
  실행 중인 셸은 번호를 유지하고, 사이드바 버튼에는 **세션 #2**처럼 표시됩니다.
- 저장한 연결에서 셸을 시작할 때마다 [별도 ID](https://github.com/movingwoo/wterm/blob/v2.1.0/docs/connections.md#탭과-세션)를 발급합니다.
  같은 번호를 다시 써도 이전 주소나 종료 요청이 새 셸에 영향을 주지 않습니다.

### 터미널

- 브라우저 폭이 900px 이상인 태블릿에서 [두 창을 좌우나 위아래로 나눌 수 있습니다](https://github.com/movingwoo/wterm/blob/v2.1.0/docs/connections.md#화면-분할).
  **이동**으로 열린 탭을 배치하고 경계선의 손잡이를 끌어 크기를 조절합니다.
- xterm.js를 6.0.0으로, 화면 맞춤(Fit)과 검색(Search) 애드온을 각각 0.11.0과 0.16.0으로 업데이트했습니다.
- 화면 크기에 따라 터미널의 마지막 행이 잘리거나 마지막 열이 스크롤바와 겹치던 문제를 고쳤습니다.
- iPhone·iPad Safari에서 화면 키보드를 열면 터미널의 마지막 행과 키 바가 키보드에 가려지던 문제를 고쳤습니다.
- 테마를 바꿔도 터미널에 남아 있는 세션 시작·종료 안내문이 새 배경에 맞는 색으로 표시됩니다.

### 설치와 업데이트

- **처음 설치**하려면 `wterm-2.1.0-linux.tar.gz` 또는 `wterm-2.1.0-macos.zip`과 `SHA256SUMS`를 내려받아
  [설치 안내](https://github.com/movingwoo/wterm/blob/v2.1.0/README.md#설치)를 따라 주세요.
- **2.0.1·2.0.2 배포판**은 W-Term 밖의 터미널에서 설치 폴더로 이동해
  [`./update.sh`를 실행](https://github.com/movingwoo/wterm/blob/v2.1.0/docs/operations.md#업데이터)하세요.
  로그인 설정, 기존 프로젝트와 저장한 연결은 유지됩니다.
- **2.0.0 이하 배포판 또는 Git 설치본**은 [설치 방식별 업데이트 절차](https://github.com/movingwoo/wterm/blob/v2.1.0/docs/operations.md#기존-설치-업데이트)를 확인하세요.

[2.0.2와 전체 변경 사항 비교](https://github.com/movingwoo/wterm/compare/v2.0.2...v2.1.0)

## [2.0.2] — 2026-12-26

### 터미널과 파일 탭을 최대 네 창에 배치

- 폭 900px 이상인 데스크톱에서 **분할**로 원하는 창만 좌우나 위아래로 나눌 수 있습니다.
  예를 들어 왼쪽에는 작업 셸을 두고 오른쪽 위에는 로그, 아래에는 SFTP 파일 목록을 띄울 수 있습니다.
- 탭을 끌거나 **이동**을 누르면 [배치할 위치를 미리 볼 수 있습니다](https://github.com/movingwoo/wterm/blob/v2.0.2/docs/connections.md#화면-분할).
  탭을 더블클릭하면 해당 창이 최대화되고, 다시 더블클릭하면 원래 배치와 비율로 돌아옵니다.
  탭을 옮기거나 창을 합쳐도 셸과 파일 전송은 계속됩니다.

### SFTP 파일 관리와 다중 전송

- 경로를 직접 입력해 폴더를 열고 이름·크기·수정일로 목록을 정렬할 수 있습니다.
- 여러 파일을 선택해 [한 번에 올리거나 내려받을 수 있습니다](https://github.com/movingwoo/wterm/blob/v2.0.2/docs/connections.md#파일-전송).
  파일은 순서대로 전송하며 다운로드할 때는 압축 없이 원래 이름으로 하나씩 받습니다.
  **전송 목록**에서 파일별로 취소하거나 실패한 파일만 다시 시도할 수 있습니다.
- 우클릭이나 **⋯** 메뉴에서 [폴더 생성, 이름 변경, 속성 확인과 권한 변경](https://github.com/movingwoo/wterm/blob/v2.0.2/docs/connections.md#원격-파일-관리)을 할 수 있습니다.
  일반 파일과 빈 폴더만 확인 후 삭제할 수 있습니다. 목록을 연 뒤 원격 폴더의 실제 경로가 바뀌면 작업을 중단합니다.

### 터미널 복사 오류 수정

- Windows와 Linux에서 `Ctrl+C`를 눌렀을 때 선택이 먼저 풀려 복사되지 않던 문제를 고쳤습니다.
  복사 후 선택이 해제되므로 다음 `Ctrl+C`로 실행 중인 명령을 중단할 수 있습니다.
- Codex·Claude 같은 전체 화면 프로그램에서 더블클릭으로 단어를, 세 번 클릭으로 한 줄을 선택할 때
  첫 클릭이 프로그램에 전달돼 화면이 바뀌던 문제를 고쳤습니다. 선택한 글자는 우클릭 메뉴로도 복사할 수 있습니다.

### 설치와 업데이트

- **처음 설치**할 때는 `wterm-2.0.2-linux.tar.gz` 또는 `wterm-2.0.2-macos.zip`과 `SHA256SUMS`를 받아
  [설치 안내](https://github.com/movingwoo/wterm/blob/v2.0.2/README.md#설치)를 따라 주세요.
- **2.0.1 배포판**은 W-Term 밖의 터미널에서 설치 폴더로 이동해 [`./update.sh`를 실행](https://github.com/movingwoo/wterm/blob/v2.0.2/docs/operations.md#업데이터)하세요.
  서버가 재시작되면 모든 셸과 파일 전송이 종료되므로 먼저 작업을 저장하고 전송을 마치세요.
- **2.0.0 이하 배포판**은 [설정과 연결 DB를 새 설치 폴더로 옮기세요](https://github.com/movingwoo/wterm/blob/v2.0.2/docs/operations.md#기존-설치-업데이트).

[2.0.1과 전체 변경 사항 비교](https://github.com/movingwoo/wterm/compare/v2.0.1...v2.0.2)

## [2.0.1] — 2026-12-23

### 연결과 터미널

- 저장한 연결 하나에서 **＋**로 독립적인 셸이나 SFTP 탭을 여러 개 열 수 있습니다.
  실행 중인 셸은 번호별로 재접속하거나 종료할 수 있습니다. 서버 재시작이나 백업 복구 후에도 추가 셸 번호를 재사용하지 않습니다.
- 저장한 연결을 드래그하거나 방향키로 정렬하면 다른 기기와 서버 재시작 후에도 순서가 유지됩니다.
- Codex·Claude 전체 화면에서 드래그한 글자가 복사되지 않는 문제를 수정했습니다.
  터치 화면에서는 **복사**로 현재 화면의 글자를 선택할 수 있습니다.
- 콘솔이 없는 macOS 환경에서 `nohup` 실행 실패로 서버를 시작할 수 없던 문제를 수정했습니다.

### 설치와 업데이트

- 사이드바에서 새 버전을 확인하거나 자동 확인을 켤 수 있습니다.
- 2.0.1부터 배포판에 [업데이트와 백업 복구 도구](https://github.com/movingwoo/wterm/blob/v2.0.1/docs/operations.md#업데이터)를 포함합니다.
  설치 도중 중단되면 `./update.sh --recover`로 이전 버전을 복구할 수 있습니다.
- 2.0.0 배포판에서는 [설정과 연결 DB를 옮기고 서비스 경로를 갱신](https://github.com/movingwoo/wterm/blob/v2.0.1/docs/operations.md#기존-설치-업데이트)하세요.

[2.0.0과 전체 변경 사항 비교](https://github.com/movingwoo/wterm/compare/v2.0.0...v2.0.1)

## [2.0.0] — 2026-12-23

### 업데이트 전 확인

- 자체 HTTPS와 인증서 관리를 종료했습니다. 기존 `tls_certfile` 또는 `tls_keyfile`이 남아 있으면
  설치 중 설정 검증과 서버 기동이 실패합니다. [HTTPS 전환 절차](https://github.com/movingwoo/wterm/blob/v2.0.0/docs/reverse-proxy.md#기존-자체-https에서-전환)를 확인하세요.
- Claude·Codex 전용 실행과 대화 기록 조회를 제거했습니다. 필요한 CLI는 셸에서 직접 실행하세요.
  기존 프로젝트의 `env`는 유지되며 `args`는 적용되지 않습니다. 터미널은 `mode=attach`만 지원합니다.
- 1.4.1의 프로젝트는 **기존 프로젝트**에서 열 수 있습니다. 개발 버전에서 연결을 저장했다면
  [기존 DB를 백업](https://github.com/movingwoo/wterm/blob/v2.0.0/docs/operations.md#연결-db-업데이트)하세요. 첫 기동 때 전용 CLI 연결이 로컬 셸 또는 SSH로 전환됩니다.

### 설치와 사용

- Linux용 `.tar.gz`와 macOS용 `.zip`에 각 운영체제의 자동 시작 스크립트를 포함합니다.
  `./install.sh`로 [설치와 로그인 비밀번호 설정](https://github.com/movingwoo/wterm/blob/v2.0.0/README.md#설치)을 함께 진행하고
  `./install.sh --set-password`로 비밀번호를 변경할 수 있습니다.
- [SSH·SFTP·로컬 셸 연결](https://github.com/movingwoo/wterm/blob/v2.0.0/docs/connections.md)을 저장하고 다른 기기에서도 같은 목록을 사용할 수 있습니다.
  SSH 터미널과 SFTP 파일 탭을 나란히 열어 파일을 전송할 수 있습니다.
- Safari의 한국어 화면 키보드에서 자모와 조합한 글자가 중복 입력되던 문제를 수정했습니다.
- 부팅 시 설정한 IP 주소가 아직 준비되지 않았다면 서버가 최대 180초 동안 기다립니다.
- 공백이 있는 경로에서 Linux 서비스가 시작되지 않는 문제를 수정했습니다.
  macOS 서비스는 첫 기동에 필요한 로그 폴더를 등록 시 준비합니다.

## [1.4.1] — 2026-08-12

- 느린 브라우저에서 PTY 출력 전송 태스크와 메모리가 무한히 쌓이지 않도록 세션별 단일 WebSocket writer와 high/low watermark 배압을 적용했다. replay·live output·status와 마지막 output·exit·close 순서도 같은 큐에서 보장한다.
- 입력 write buffer가 큰 단일 프레임으로 1 MiB 상한을 넘던 문제를 고쳤다. UTF-8 메시지는 통째로 받아들이거나 버리고, partial write와 EAGAIN에서도 이미 받은 바이트를 보존한다.
- `projects.json`을 fail-closed로 검증한다. 중복/빈 프로젝트, 잘못된 타입·범위·origin·Argon2id 해시, 인증서/키 한쪽만 있는 구성과 보호되지 않은 non-loopback TCP bind는 기동 전에 거부한다.
- 같은 프로젝트·에이전트의 attach/new/resume/end와 grace/idle 만료를 세션 키별로 직렬화해 동시 요청이 막 시작한 PTY를 잘못 종료하거나 죽어가는 PTY에 붙는 경합을 막았다.
- 원격 이어하기 기록 조회에 전체 timeout과 `있음`/`없음`/`확인 실패` 상태를 도입했다. 인증·호스트 키·네트워크·명령 실패에서는 새 세션으로 조용히 폴백하지 않고 재시도 가능한 안내를 표시한다.

## [1.4.0] — 2026-08-12

- 큰 진입점의 관심사를 빌드 없는 모듈로 분리했다. 서버의 인증·감사·프로젝트 상태와 프론트의 상태 연결·프로젝트 카드·테마·모바일 키 바가 각각 독립 파일을 갖고, `main.py`와 `app.js`는 라우트 및 탭/pane 조정에 집중한다.
- 프로젝트 목록의 브라우저별 10초 폴링을 상태 WebSocket 푸시로 바꿨다. 세션 시작·종료는 즉시 반영하고 외부에서 생긴 기록은 서버 한 곳에서만 저빈도로 재검사한다.
- `projects.json`에서 프로젝트별 Claude/Codex 실행 인자와 공통 환경변수를 지정할 수 있다. 로컬·SSH 세션에 동일하게 적용하며 설정값은 프로젝트 목록이나 감사 로그에 노출하지 않는다.
- 터미널 스크롤백 검색을 추가했다. 각 창의 검색 버튼이나 Ctrl+F(macOS는 ⌘F)로 열고, 일치 항목 수와 이전·다음 이동을 지원한다.
- macOS에서 간헐적으로 멎던 TLS WebSocket 스모크를 안정화했다. Uvicorn의 이벤트 루프와 HTTP/WebSocket 구현 및 관련 버전을 명시하고, TLS 검증 클라이언트를 비동기 구현으로 바꿨다.

## [1.3.0] — 2026-08-12

- 모바일 프로젝트 목록을 터미널 위의 서랍으로 바꿨다. 세션을 고르면 자동으로 닫히고, 배경이나 왼쪽 핸들로 여닫는다. 주소창이 움직이는 높이와 노치·홈 인디케이터 여백도 반영한다.
- 모바일 터미널의 기본 글자를 16px로 올렸다. 키 바에서 12~20px로 조절하며 열린 모든 탭과 새 탭에 적용되고 새로고침 뒤에도 유지된다.
- 토큰이 512개 상한에 밀려 폐기되면 인증 watchdog이 즉시 깨어 열린 WebSocket을 4401로 닫는다. 실제 로그인 513회와 PTY 재접속을 왕복하는 회귀 테스트를 추가했다.
- UI 변경 릴리즈에서 테마·사이드바 상태 조합·포커스·복사/붙여넣기·모바일 키 바를 실제 화면으로 확인하는 브라우저 체크리스트를 추가했다.

## [1.2.0] — 2026-08-11

- 종료가 셸의 백그라운드 잡까지 정리한다. SIGHUP을 먼저 보내 `exit`과 같은 결과를 만든다 — 전에는 고아 프로세스가 남았고, 종료마다 10초가 걸렸다.
- 대기 알림이 실제로 온다. Claude·Codex의 알림 채널을 세션마다 켜고, Codex가 쓰는 OSC 9도 받는다 (전에는 두 CLI 모두 wterm 안에서 조용했다).
- 테마 (시스템·라이트·다크). 기본은 시스템 설정을 따라간다. 라이트는 작은 UI 글자와 ANSI 전경을 짙게 조정했고, 다크는 기존 색 그대로다.
- 사이드바 카드의 버튼 줄 정렬. 라이브 세션이 섞여 있으면 줄마다 오른쪽 끝이 달랐다.
- 윈도우·리눅스에서 Ctrl+C/Ctrl+V로 복사·붙여넣기가 된다. 키보드 배열·IME에 따라 달라지는 문자 대신 물리 C/V 키를 판별한다 (선택이 없을 때의 Ctrl+C는 그대로 인터럽트). 클립보드는 브라우저가 다루고 페이지는 클립보드 권한을 쓰지 않는다.
- 창의 빈자리를 눌러도 터미널이 키보드 포커스를 가져간다. 전에는 그 상태에서 선택은 되는데 복사·붙여넣기만 조용히 안 됐다.
- 프론트엔드 수정이 바로 반영된다. `/`와 `/static`에 `Cache-Control: no-cache`를 붙여 쓰기 전에 확인하게 했다 — 전에는 헤더가 없어 브라우저가 며칠 묵은 `app.js`를 그대로 썼다.

## [1.1.0] — 2026-08-09

- 세션 탭. 여러 세션을 동시에 열어두고 전환한다 (프론트엔드 전용, 프로토콜 변경 없음).
- 좌우 2분할. 넓은 화면에서 두 세션을 동시에 본다. 좁아지면 자동으로 합쳐진다.
- 모바일 키 바. 폰 소프트 키보드에 없는 Esc·Tab·Ctrl·방향키를 터미널 아래에서 보낸다.
- 벨 알림. 세션이 사람을 부르면 탭·문서 제목에 표시하고 선택적으로 브라우저 알림을 띄운다.
- 세션 종료 버튼 (`POST /api/session/end`). 유예 만료나 덮어쓰기를 기다리지 않고 끝낸다.
- 새로고침하면 보던 탭이 복원된다 (`#<프로젝트>/<에이전트>`).
- 종료 중인 세션을 더 이상 라이브로 보고하지 않는다. 유예 만료 직후 재접속하면 죽어가는 PTY에 붙거나, 종료가 중간에 취소돼 SIGTERM만 맞은 자식이 남을 수 있었다.
- 인증 전 거절은 감사 로그에 접어서 기록한다. 인증 없는 상대가 로그를 무한히 늘릴 수 없다.

## [1.0.0] — 2026-08-07

첫 정식 릴리즈. 브라우저에서 Claude Code / Codex / 로그인 셸을 원격 제어하는 내부망용
웹 터미널 — 연결이 끊겨도 살아남는 PTY 세션과 재접속 화면 복원, Claude/Codex 이어하기,
ssh 원격 프로젝트, 자체 HTTPS(무중단 인증서 리로드), 부팅 자동 기동(launchd/systemd).

앞단 네트워크 경계를 전제로 한 2차 잠금: Origin 검증, argon2id 인증과 시도 제한,
서버가 판정하는 토큰 만료와 즉시 로그아웃, CSP를 포함한 응답 헤더, 90일 감사 로그
(터미널 내용은 남기지 않음), 선택적 유휴 세션 종료.

[미출시]: https://github.com/movingwoo/wterm/compare/v2.1.0...main
[2.1.0]: https://github.com/movingwoo/wterm/releases/tag/v2.1.0
[2.0.2]: https://github.com/movingwoo/wterm/releases/tag/v2.0.2
[2.0.1]: https://github.com/movingwoo/wterm/releases/tag/v2.0.1
[2.0.0]: https://github.com/movingwoo/wterm/releases/tag/v2.0.0
[1.4.1]: https://github.com/movingwoo/wterm/releases/tag/v1.4.1
[1.4.0]: https://github.com/movingwoo/wterm/releases/tag/v1.4.0
[1.3.0]: https://github.com/movingwoo/wterm/releases/tag/v1.3.0
[1.2.0]: https://github.com/movingwoo/wterm/releases/tag/v1.2.0
[1.1.0]: https://github.com/movingwoo/wterm/releases/tag/v1.1.0
[1.0.0]: https://github.com/movingwoo/wterm/releases/tag/v1.0.0
