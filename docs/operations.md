# 서버 운영과 문제 해결

[전체 문서](README.md) · [서버 설정](configuration.md) · [리버스 프록시](reverse-proxy.md) · [배포 점검표](release-checklist.md)

## 시작과 종료

저장소 루트에서 실행합니다. **서버를 중지하면 모든 기기의 로그인, 셸, 파일 전송이 종료됩니다.**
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

## 부팅 시 자동 시작

먼저 [일반 사용자로 설치](../README.md#설치)하고 로그인과 셸 실행을 확인하세요.
서비스를 실행할 계정으로 로그인한 상태에서 아래 표의 **설치** 명령을 한 번 실행합니다.
설치 스크립트는 실행 중인 서버를 중지하고 현재 저장소 경로에 서비스를 등록해 시작합니다.
로그인 전에도 같은 계정 권한으로 실행됩니다.

| 작업 | macOS | Linux (systemd) |
| --- | --- | --- |
| 설치 | `sudo ./scripts/install-launchd.sh` | `sudo ./scripts/install-systemd.sh` |
| 상태 | `sudo launchctl print system/com.wterm.server` | `systemctl status wterm.service` |
| 서비스 제거 | `sudo ./scripts/install-launchd.sh --uninstall` | `sudo ./scripts/install-systemd.sh --uninstall` |

- 설치와 제거는 W-Term 서비스만 관리합니다. 웹서버는 별도로 관리하세요.
- 재부팅 후 새 셸에서 명령이 실행되는지와 SSH 접속을 확인하세요. 서비스의 `PATH`와
  SSH 에이전트 환경은 터미널에서 직접 시작했을 때와 다를 수 있습니다.
- 두 서비스 모두 비정상 종료 시 다시 시작합니다. 정상 중지는 `./stop.sh`를 사용하세요.
  macOS의 `launchctl kickstart -k`는 셸 정리를 건너뛸 수 있습니다.
  Linux에서는 `sudo systemctl restart wterm.service`로도 정상 재시작할 수 있습니다.
- `stop.sh`가 20초 안에 정상 종료하지 못해 강제 종료하면 서비스가 다시 시작될 수 있습니다.
  이 경우 스크립트 안내와 서비스 상태를 확인하세요.

## 연결 DB 업데이트

**신규 설치는 백업할 DB가 없으므로 이 절차를 건너뜁니다.** 기존 설치에서는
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
| 시작되지 않거나 브라우저가 연결되지 않음 | `logs/wterm.out`과 `logs/wterm.log`를 확인합니다. JSON 오류, 포트 충돌, [이전 HTTPS 설정](reverse-proxy.md#기존-자체-https에서-전환)이 남아 있는지 확인하세요. Linux에서는 `journalctl -u wterm.service`도 확인합니다. |
| 로그인 화면이 나타나지 않음 | 새 브라우저 프로필로 접속합니다. `password_hash`가 없거나 `null`이면 [비밀번호 설정](configuration.md#로그인-비밀번호-변경) 후 재시작합니다. |
| 로그인은 되지만 소켓 연결에 실패함 | [감사 로그](security.md#감사-로그)에서 `reason=origin`을 찾고 프록시의 `Host`, 접속 포트, WebSocket 전달을 확인합니다. |
| 변경한 서버나 경로가 적용되지 않음 | 기존 셸을 종료하고 새로 열거나 파일 탭을 닫았다가 다시 엽니다. [탭과 세션](connections.md#탭과-세션)을 참고하세요. |
| 연결을 삭제할 수 없음 | 다른 기기의 파일 탭과 분리된 셸을 포함해 사용 중인 연결을 확인합니다. 서버를 삭제하려면 참조하는 연결부터 옮깁니다. |
| SSH는 되지만 SFTP가 열리지 않음 | 서버의 SFTP 지원 여부, 원격 폴더 권한, [서버 지문](connections.md#첫-접속과-서버-지문)을 확인합니다. |
| 업로드 도중 원격 연결이 끊김 | `sftp-cleanup-error`가 남았다면 대상 폴더의 `.wterm-*.part` 파일을 확인합니다. 진행 중인 전송에 속한 파일은 건드리지 마세요. |
| 로컬에서는 열리지만 다른 기기에서 접속할 수 없음 | VPN 접근 권한, 앞단 웹서버의 HTTPS 주소와 [프록시 연결](reverse-proxy.md#연결-확인)을 확인합니다. |
