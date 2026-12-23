# 서버 운영과 문제 해결

[전체 문서](README.md) · [서버 설정](configuration.md) · [리버스 프록시](reverse-proxy.md) · [배포 점검표](release-checklist.md)

## 시작과 종료

설치 폴더에서 실행합니다. **서버를 중지하면 모든 기기의 로그인, 셸, 파일 전송이 종료됩니다.**
작업을 저장하고 전송을 마친 뒤 진행하세요. 저장한 연결과 서버 정보는 유지됩니다.

| 동작 | 직접 실행 | 자동 시작 서비스 설치 후 |
| --- | --- | --- |
| 시작 | `./start.sh` | `sudo ./start.sh` |
| 정상 종료 | `./stop.sh` | `./stop.sh` |
| 재시작 | `./stop.sh && ./start.sh` | `./stop.sh && sudo ./start.sh` |

서비스를 설치한 컴퓨터에서 `start.sh`는 등록된 launchd 또는 systemd 서비스를 시작합니다.
이때만 관리자 권한이 필요합니다. 직접 실행할 때는 일반 사용자로 시작하세요.
코드나 `projects.json`을 변경한 뒤에는 재시작합니다.
기존에 W-Term에서 HTTPS를 직접 사용했다면 [전환 절차](reverse-proxy.md#기존-자체-https에서-전환)를 먼저 확인하세요.

`logs/wterm.pid`는 `stop.sh`가 사용하는 PID 파일이자 중복 실행을 막는 잠금입니다.
이미 실행 중이라는 안내가 나오면 프로세스와 로그부터 확인하세요. 실행 중에 이 파일을 지우면
정상 종료나 중복 실행 방지에 문제가 생길 수 있습니다.

## 업데이터

사이드바의 버전 번호를 누르면 현재 버전과 열린 셸·파일 연결 수가 표시됩니다.
**지금 확인**을 누르면 서버가 [GitHub 정식 배포판](https://github.com/movingwoo/wterm/releases/latest)을 조회합니다.
브라우저에서 자동 확인을 켜면 로그인 후와 페이지를 열어 둔 동안 하루 간격으로 확인합니다.
기본값은 꺼짐입니다. 서버는 여러 브라우저의 자동 확인 결과를 하루 동안 공유합니다.
직접 확인하거나 조회에 실패한 뒤에는 1분간 기존 결과를 사용합니다. 설치는 자동으로 시작되지 않습니다.

`update.sh`와 `RELEASE.json`이 들어 있는 배포판에서 사용합니다. Git으로 설치했다면 변경 사항을
보존한 뒤 Git으로 갱신하세요. 업데이터가 없는 기존 배포판은 아래 [이전 절차](#기존-설치-업데이트)를 따르세요.

1. **W-Term 밖의 터미널**에서 설치 계정으로 설치 폴더를 엽니다. `./update.sh --check`로
   버전만 확인할 수 있습니다. 설치에는 첫 설치 때와 마찬가지로 uv가 필요합니다.
2. 다른 기기의 셸도 저장하고 파일 전송을 마칩니다. 서비스로 실행 중이라면 먼저 `sudo -v`로
   재시작 권한을 확인합니다. **업데이터 자체는 sudo 없이** `./update.sh`로 실행합니다.
3. 정식판의 운영체제별 파일과 `SHA256SUMS`를 받아 체크섬과 배포 파일 목록을 검사합니다.
   로컬에서 수정한 배포 파일이나 같은 이름의 새 파일이 있으면 중지 전에 알려 줍니다.
   파일과 체크섬은 같은 GitHub 릴리즈에서 가져오므로 게시 계정과 배포 경로를 신뢰해야 합니다.
4. 확인 질문에 동의하면 서버를 중지하고 기존 설치 파일, 가상환경, `projects.json`과
   연결 DB를 `data/updates/backup-…`에 백업합니다. 새 환경 설치와 DB 검사를 마치면
   원래 실행 중이었던 서버만 시작해 HTTP 응답을 확인합니다. 실패하면 이전 설치로 복구합니다.
   **기존 로그인, 실행 중이던 셸과 파일 전송은 복구되지 않습니다.**

설치 후 문제가 생기면 출력된 명령을 사용합니다. 예를 들어 백업 폴더가
`data/updates/backup-abc12345`이면 `./update.sh --rollback backup-abc12345`를 실행합니다.
**설정과 연결 DB도 그 시점으로 돌아갑니다.** 복구 직전의 설치도 별도 백업으로 보관합니다.
백업에는 `BACKUP.json`으로 설정과 배포 목록, 연결 DB의 체크섬을 기록합니다. 설치 직후처럼
DB가 아직 없다면 그 사실도 기록합니다. 복구할 때 필요한 파일이 없거나 체크섬이 다르면
서버를 중지하기 전에 거부합니다. 백업 폴더의 파일을 따로 옮기거나 수정하지 마세요.
백업에는 로그인 설정과 접속 정보가 있으므로 접근 권한을 제한하고, 정상 동작을 확인한 뒤
더 이상 필요하지 않은 백업을 정리하세요. 자동 복구가 중단되면 먼저 서버 상태와 출력된
백업 경로를 확인하고 아래 절차로 코드, 설정, DB를 함께 복원하세요.

## 기존 설치 업데이트

**2.0.0 배포판에서 2.0.1로 옮길 때는** 아래 순서로 새 폴더에 설치합니다.
2.0.0에는 업데이터가 없으므로 기존 서버를 중지한 뒤 로그인 설정과 연결 DB를 직접 옮기세요.
이전 버전으로 되돌려야 할 경우를 위해 기존 설치 폴더는 그대로 보관하세요.

**1.4.1에서 옮길 때는 `projects.json`에 프로젝트와 로그인 설정이 들어 있습니다.**
프로젝트는 **기존 프로젝트**에 그대로 표시됩니다. 저장한 연결 목록으로 자동 복사되지는 않습니다.
개발 버전에서 연결을 저장했다면 `data/connections.sqlite3`도 필요합니다.

1. 자체 HTTPS를 사용했다면 먼저 [앞단 웹서버와 인증서 갱신 작업](reverse-proxy.md#기존-자체-https에서-전환)을 준비하세요.
   압축 파일로 업데이트한다면 [첫 설치 명령](../README.md#설치)에서 **마지막 `&& ./install.sh`를 빼고**
   실행하세요. 체크섬을 확인하고 별도 폴더에 압축을 푼 뒤 기존 설정을 옮겨야 합니다.
2. 작업을 저장하고 **기존 폴더에서 `./stop.sh`를 실행**하세요. `projects.json`을 백업하고
   `data/connections.sqlite3`가 있으면 [DB 백업](#연결-db-업데이트)도 만드세요.
3. **새 폴더에 `projects.json`을 권한 `600`으로 복사**하세요. DB가 있으면 `data/`를
   권한 `700`으로 만들고 백업본을 `data/connections.sqlite3`에 권한 `600`으로 복사하세요.
   같은 폴더에서 Git으로 업데이트할 때는 코드만 갱신하고 기존 설정과 DB를 사용합니다.
4. 새 버전에 사용할 `projects.json`에서 **`tls_certfile`과 `tls_keyfile`을 삭제**하세요.
   `null`로 남겨도 설치 중 검증에 실패합니다. 접속 주소는 `127.0.0.1` 또는
   [유닉스 소켓](reverse-proxy.md#유닉스-소켓-사용)으로 설정하세요.
5. 새 버전의 폴더에서 **일반 사용자로 `./install.sh`를 실행**하세요. 기존 비밀번호를 유지합니다.
   로그인이 꺼져 있다는 안내가 나오면 시작 전에 `./install.sh --set-password`로 비밀번호를 설정하세요.
6. 서비스가 이전 경로를 가리킨다면 **새 폴더에서 [서비스를 다시 등록](#부팅-시-자동-시작)**하세요.
   등록과 동시에 시작됩니다. 경로가 그대로이거나 직접 실행하는 경우에는 [기존 방식으로 시작](#시작과-종료)하세요.
   로그인, 프로젝트 목록과 셸 실행을 확인하세요. 다른 기기에서도 사용한다면 [HTTPS와 WebSocket](reverse-proxy.md#연결-확인)을 확인하세요.

되돌릴 때는 새 서버를 중지한 뒤 이전 코드와 설정을 복원하세요. DB를 갱신했다면 이전 버전의 백업을 사용합니다.
서비스 등록 경로가 바뀌었다면 이전 폴더에서 다시 등록하세요.

## 부팅 시 자동 시작

처음 등록할 때는 [일반 사용자로 설치](../README.md#설치)하고 로그인과 셸 실행을 확인하세요.
서비스를 실행할 계정으로 로그인한 상태에서 해당 운영체제의 **설치** 명령을 실행합니다.
압축 파일에는 해당 운영체제용 등록 스크립트만 들어 있습니다.
등록 스크립트는 현재 폴더에서 실행 중인 서버를 중지하고 이 경로에 서비스를 등록해 시작합니다.
로그인 전에도 같은 계정 권한으로 실행됩니다.

| 작업 | Linux (systemd) | macOS (launchd) |
| --- | --- | --- |
| 설치 | `sudo ./scripts/install-systemd.sh` | `sudo ./scripts/install-launchd.sh` |
| 상태 | `systemctl status wterm.service` | `sudo launchctl print system/com.wterm.server` |
| 서비스 제거 | `sudo ./scripts/install-systemd.sh --uninstall` | `sudo ./scripts/install-launchd.sh --uninstall` |

- 설치와 제거는 W-Term 서비스만 관리합니다. 웹서버는 별도로 관리하세요.
- 재부팅 후 새 셸에서 명령이 실행되는지와 SSH 접속을 확인하세요. 서비스의 `PATH`와
  SSH 에이전트 환경은 터미널에서 직접 시작했을 때와 다를 수 있습니다.
- 두 서비스 모두 비정상 종료 시 다시 시작합니다. 정상 중지는 `./stop.sh`를 사용하세요.
  macOS의 `launchctl kickstart -k`는 셸 정리를 건너뛸 수 있습니다.
  Linux에서는 `sudo systemctl restart wterm.service`로도 정상 재시작할 수 있습니다.
- `stop.sh`가 20초 안에 정상 종료하지 못해 강제 종료하면 서비스가 다시 시작될 수 있습니다.
  이 경우 스크립트 안내와 서비스 상태를 확인하세요.

## 연결 DB 업데이트

**`data/connections.sqlite3`가 없으면 이 절차를 건너뜁니다.** 기존 DB가 있다면
W-Term을 중지하고 서비스 계정으로 `data/connections.sqlite3`를 백업하세요.
다음 명령은 `data/`에 새 백업을 만들고 경로를 출력합니다. 백업과 `projects.json`은
접근을 제한한 별도 위치에도 보관하세요.

```bash
.venv/bin/python - <<'PYTHON'
import sqlite3
from contextlib import closing
from tempfile import NamedTemporaryFile

with closing(sqlite3.connect("file:data/connections.sqlite3?mode=ro", uri=True)) as source:
    with NamedTemporaryFile(dir="data", prefix="connections.sqlite3.", suffix=".bak", delete=False) as backup:
        with closing(sqlite3.connect(backup.name)) as destination:
            source.backup(destination)
        print(backup.name)
PYTHON
```

기존 연결 DB를 처음 열 때 스키마를 버전 2로 갱신합니다. 기존 Claude·Codex 연결은
서버가 있으면 SSH, 없으면 로컬 셸이 됩니다. ID·이름·서버 참조·시작 폴더는 유지하고
대화 시작 옵션인 `start` 열은 제거합니다. 초기 실험 버전의 서버 중 키 파일을 지정하지 않은
키 방식은 한 번만 자동 인증으로 전환합니다. 설정이나 외래 키 검증에 실패하면 변경을 롤백합니다.

이전 버전은 새 DB를 읽지 못합니다. 이전 버전으로 복구하려면 다음 순서를 따르세요.

1. 서버를 중지하고 현재 DB와 같은 이름의 `-wal`·`-shm`·`-journal` 파일이 있다면 DB와 함께 별도 보관합니다.
2. 이전 코드와 해당 버전의 백업을 복원합니다. DB 파일은 `data/connections.sqlite3`에 두고
   서비스 계정 소유인지와 파일 권한 `600`을 확인합니다. 백업 이후의 변경은 복원되지 않습니다.
3. 서버를 시작하고 로그인한 뒤 연결 목록과 접속 대상을 확인합니다.

## 증상별 점검

| 증상 | 확인할 곳 |
| --- | --- |
| 설치 중 `uv`를 찾지 못함 | [uv](https://docs.astral.sh/uv/getting-started/installation/) 설치 후 새 터미널에서 다시 실행합니다. 설치 스크립트는 `PATH`와 `~/.local/bin/uv`를 확인합니다. |
| 비밀번호 입력을 숨길 수 없다는 안내가 나옴 | 대화형 터미널에서 일반 사용자로 `./install.sh`를 실행하세요. 비밀번호는 명령행 인자나 파이프로 전달할 수 없습니다. |
| 업데이트 후 예전 화면이나 연결 목록이 보임 | 등록된 서비스의 실행 경로와 새 설치 폴더의 `projects.json`, `data/connections.sqlite3`를 확인합니다. [경로를 옮겼다면 서비스를 다시 등록](#기존-설치-업데이트)하세요. |
| 기동 메시지는 나왔지만 접속되지 않음 | PID 파일이 생긴 뒤에도 TCP 주소를 최대 180초 기다릴 수 있습니다. `logs/wterm.log`에서 주소 대기 기록과 `host` 설정을 확인하세요. |
| 시작되지 않거나 브라우저가 연결되지 않음 | `logs/wterm.out`과 `logs/wterm.log`를 확인합니다. JSON 오류, 포트 충돌, [이전 HTTPS 설정](reverse-proxy.md#기존-자체-https에서-전환)이 남아 있는지 확인하세요. Linux에서는 `journalctl -u wterm.service`도 확인합니다. |
| 로그인 화면이 나타나지 않음 | 새 브라우저 프로필로 접속합니다. `password_hash`가 없거나 `null`이면 [비밀번호 설정](configuration.md#로그인-비밀번호-변경) 후 재시작합니다. |
| 로그인은 되지만 소켓 연결에 실패함 | [감사 로그](security.md#감사-로그)에서 `reason=origin`을 찾고 프록시의 `Host`, 접속 포트, WebSocket 전달을 확인합니다. |
| 변경한 서버나 경로가 적용되지 않음 | 기존 셸을 종료하고 새로 열거나 파일 탭을 닫았다가 다시 엽니다. [탭과 세션](connections.md#탭과-세션)을 참고하세요. |
| 연결을 삭제할 수 없음 | 다른 기기의 파일 탭과 분리된 셸을 포함해 사용 중인 연결을 확인합니다. 서버를 삭제하려면 참조하는 연결부터 옮깁니다. |
| SSH는 되지만 SFTP가 열리지 않음 | 서버의 SFTP 지원 여부, 원격 폴더 권한, [서버 지문](connections.md#첫-접속과-서버-지문)을 확인합니다. |
| 업로드 도중 원격 연결이 끊김 | `sftp-cleanup-error`가 남았다면 대상 폴더의 `.wterm-*.part` 파일을 확인합니다. 진행 중인 전송에 속한 파일은 건드리지 마세요. |
| 로컬에서는 열리지만 다른 기기에서 접속할 수 없음 | VPN 접근 권한, 앞단 웹서버의 HTTPS 주소와 [프록시 연결](reverse-proxy.md#연결-확인)을 확인합니다. |
