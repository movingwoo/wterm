# 다른 기기에서 접속하기

[전체 문서](README.md) · [서버 설정](configuration.md) · [보안](security.md)

같은 컴퓨터에서는 기본 주소 `http://127.0.0.1:8877`로 접속합니다.
다른 기기에서는 **내부망이나 VPN에만 열어 둔 웹서버**의 HTTPS 주소를 사용하세요.
웹서버가 인증서와 HTTPS·WSS를 담당하고, W-Term은 로컬 HTTP·WebSocket 요청을 받습니다.

## 웹서버 설정

1. W-Term의 [비밀번호 로그인](configuration.md#로그인-비밀번호-변경)을 켜고
   `host`는 `127.0.0.1`, `port`는 `8877`로 둡니다. [첫 설치](../README.md#설치)의 기본 구성입니다.
2. 같은 컴퓨터의 웹서버에서 W-Term 전용 호스트 이름을 지정합니다.
   접속할 기기에서 이 이름이 내부 주소로 해석되고, 해당 이름의 인증서를 신뢰할 수 있어야 합니다.
3. 사이트 루트 `/` 아래의 모든 요청을 `127.0.0.1:8877`로 전달합니다.
   터미널 `/ws/`와 상태·파일·이미지 탭 `/api/` 모두 WebSocket 업그레이드가 필요합니다.
4. 브라우저가 보낸 `Host`(포트 포함)와 `Origin`을 유지하세요. `X-Forwarded-Proto`는
   웹서버가 외부 접속 방식에 맞춰 `https`로 설정합니다. 클라이언트가 보낸 값을 그대로 신뢰하지 마세요.

예를 들어 기존 [Caddy HTTPS 사이트](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)의
사이트 블록에는 다음 한 줄을 넣습니다. 이 설정은 일반 HTTP와 WebSocket을 함께 전달합니다.

```caddyfile
reverse_proxy 127.0.0.1:8877
```

기본 구성에서는 `allowed_origins`를 비워 둡니다. 웹서버가 `Host`를 변경해야 할 때만
[허용 출처](configuration.md#프록시와-origin)에 브라우저의 실제 접속 주소를 지정하세요.
TCP에서는 [Uvicorn의 신뢰 프록시 설정](https://uvicorn.dev/settings/#http)을 따릅니다.
`FORWARDED_ALLOW_IPS`를 설정한다면 실제 프록시 주소로 제한하세요.

## 유닉스 소켓 사용

TCP 포트를 열지 않으려면 `projects.json`에 `"uds": "/srv/wterm/run/wterm.sock"`을 추가하고
[W-Term을 재시작](operations.md#시작과-종료)합니다. 경로는 환경에 맞춰 바꾸세요.
이때 `host`와 `port`는 사용하지 않습니다. W-Term과 웹서버만 소켓에 접근할 수 있도록
디렉터리 권한을 설정하고, 위의 Caddy 설정을 다음 한 줄로 교체합니다.

```caddyfile
reverse_proxy unix//srv/wterm/run/wterm.sock
```

유닉스 소켓에서는 W-Term이 `X-Forwarded-Proto`를 직접 읽습니다. 헤더가 없으면 HTTPS로 간주합니다.

## 기존 자체 HTTPS에서 전환

**새 버전의 `./install.sh`를 실행하기 전에** 다음 순서로 전환합니다.
기존 `tls_certfile` 또는 `tls_keyfile` 항목이 하나라도 남으면 설치 스크립트와 서버 모두 설정을 거부합니다.

1. 기존 도메인과 인증서를 담당할 웹서버를 준비합니다. 기존 W-Term과 같은 주소·포트를 쓴다면
   두 프로세스가 동시에 점유하지 않도록 전환 시점을 정하세요.
2. 예전 인증서 갱신 설정에 `logs/wterm.pid`로 `SIGHUP`을 보내는 명령이 있으면 제거합니다.
   새 W-Term에 이 신호가 전달되면 실행 중인 서버가 종료될 수 있습니다.
3. 이전 설치가 만든 macOS `com.wterm.certrenew` 또는 Linux `wterm-certrenew.timer`와
   `wterm-certrenew.service`의 사용 여부를 확인합니다. 다른 도메인의 갱신도 맡고 있다면 먼저 대체 일정을
   마련하세요. 사용이 끝난 작업은 운영체제에서 별도로 해제합니다. 새 설치 스크립트는 이 작업들을 변경하지 않습니다.
4. [기존 설치 업데이트](operations.md#기존-설치-업데이트) 절차에 따라 서버를 중지하고 설정을 백업합니다.
   새 버전에서 사용할 `projects.json`에서 두 인증서 항목을 삭제하고 `host`를 `127.0.0.1`로 바꾸거나
   `uds`를 지정합니다. `password_hash`는 유지하고 `allow_insecure_tcp`는 기본값 `false`로 둡니다.
5. 웹서버의 전달 대상과 W-Term의 새 포트 또는 소켓 경로가 일치하는지 확인하세요.
   설치를 마치고 새 서버를 시작한 뒤 웹서버에 프록시 설정을 적용합니다.

## 연결 확인

- 다른 기기에서 HTTPS 주소로 로그인합니다. 브라우저에서 로그인 쿠키에 `Secure`가 붙는지 확인하세요.
- 연결 목록을 불러온 뒤 SSH 셸에서 명령을 실행하고 SFTP 파일 탭에서
  [이미지 미리보기](connections.md#이미지-미리보기)를 엽니다.
  브라우저 개발자 도구에서 다음 네 경로가 `wss://`로 연결되고 응답을 받는지 확인하세요.
  HTTP/1.1에서 WebSocket 업그레이드에 성공하면 `101 Switching Protocols`가 반환됩니다.

  | 경로 | 확인할 동작 |
  | --- | --- |
  | `/api/projects/ws` | 셸을 열면 연결 목록에 실행 상태가 표시됩니다. |
  | `/ws/{연결 ID}` | 입력한 명령의 결과가 터미널에 표시됩니다. |
  | `/api/sftp/ws` | 파일 탭에 원격 폴더의 목록이 표시됩니다. |
  | `/api/images/ws` | 처음 이미지를 열 때 연결되고 그림이 표시됩니다. |

- 화면만 열리고 연결되지 않으면 WebSocket 전달 설정과 `Host`, `Origin`, `X-Forwarded-Proto`를 확인합니다.
  출처 검사 실패는 [감사 로그](security.md#감사-로그)에 `reason=origin`으로 기록됩니다.
- 다른 기기에서 W-Term의 로컬 포트로 직접 접속할 수 없어야 합니다.
