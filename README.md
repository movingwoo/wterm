# W-Term

브라우저에서 로컬 셸과 SSH 터미널을 열고 SFTP로 원격 파일을 관리하는 개인용 웹 터미널입니다.  
터미널의 파일 링크나 SFTP 목록에서 [이미지를 열어](docs/connections.md#이미지-미리보기) 셸 옆에 놓을 수 있습니다.  
브라우저 폭이 900px 이상이면 [화면을 분할](docs/connections.md#화면-분할)해 데스크톱에서는 최대 네 창, 태블릿에서는 두 창을 함께 볼 수 있습니다.

**W-Term은 실행 계정의 권한으로 명령을 실행합니다.**  
다른 기기에서는 [내부망이나 VPN](docs/security.md)에서만 [HTTPS 리버스 프록시](docs/reverse-proxy.md)를 통해 접속하세요.

[변경 이력](CHANGELOG.md) · [기존 설치 업데이트](#업데이트) · [전체 문서](docs/README.md)

## 설치

Linux 또는 macOS에 [uv](https://docs.astral.sh/uv/getting-started/installation/)를 준비합니다.  
[최신 릴리즈](https://github.com/movingwoo/wterm/releases/latest)에서 `SHA256SUMS`와 운영체제에 맞는 파일을 내려받습니다.

**Linux**

```bash
archive=$(awk '/-linux\.tar\.gz$/ {print $2}' SHA256SUMS)
sha256sum --ignore-missing -c SHA256SUMS &&
  tar -xzf "$archive" &&
  cd "${archive%.tar.gz}"
```

**macOS**

```bash
archive=$(awk '/-macos\.zip$/ {print $2}' SHA256SUMS)
shasum -a 256 --ignore-missing -c SHA256SUMS &&
  unzip "$archive" &&
  cd "${archive%.zip}"
```

### 시작과 첫 연결

압축을 푼 폴더에서 다음 명령을 실행하고 로그인 비밀번호를 설정합니다.

```bash
./install.sh && ./start.sh
```

같은 컴퓨터의 브라우저에서 [http://127.0.0.1:8877](http://127.0.0.1:8877)에 로그인합니다.  
**연결 추가**에서 **로컬 셸**을 선택하고 저장한 뒤 연결 이름을 누르면 터미널이 열립니다.  
[SSH와 SFTP 연결](docs/connections.md#연결-추가와-복제)도 같은 메뉴에서 추가할 수 있습니다.

[시작과 종료](docs/operations.md#시작과-종료) · [부팅 시 자동 시작](docs/operations.md#부팅-시-자동-시작) · [로그인 비밀번호 변경](docs/configuration.md#로그인-비밀번호-변경)

## 업데이트

**업데이트 전에 모든 기기에서 작업을 저장하고 파일 전송을 마치세요.**  
서버를 중지하면 열려 있는 셸과 파일 전송이 종료됩니다.

**2.1.0부터** W-Term의 [라이선스](#라이선스)가 MIT에서 AGPL-3.0-only로 바뀌었습니다.
저장한 SSH·로컬 연결은 그대로 남습니다. 이전에 북마크한 셸 주소는 더 이상 복원되지 않으므로
업데이트 후 [연결 목록에서 셸을 여세요](docs/connections.md#탭과-세션).

- **배포판**에 `update.sh`와 `RELEASE.json`이 있으면 사이드바의 버전을 누르고 **지금 확인**을 선택합니다.
  업데이트하려면 W-Term 밖의 터미널에서 설치 폴더로 이동해 [`./update.sh`를 실행](docs/operations.md#업데이터)합니다.
- **업데이터가 없는 배포판**은 [설정과 연결 DB를 새 폴더로 옮기세요](docs/operations.md#기존-설치-업데이트).
- **Git으로 설치한 경우** 로컬 변경을 보존하고 [Git으로 갱신](docs/operations.md#기존-설치-업데이트)하세요.

## 라이선스

Copyright (c) 2026 movingwoo

W-Term은 [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`)에 따라 배포됩니다.  
함께 배포하는 xterm.js와 애드온은 [MIT 라이선스](THIRD_PARTY_NOTICES.md)를 따릅니다.
