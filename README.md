# W-Term

** 프라이빗 웹 터미널**  
브라우저에서 SSH, SFTP 사용을 위한 개인용 터미널입니다.

## 설치

보안을 위해 VPN 환경을 권장합니다.

Linux 또는 macOS에서 [uv](https://docs.astral.sh/uv/getting-started/installation/)를 준비합니다.

[GitHub Releases](https://github.com/movingwoo/wterm/releases)에서 사용할 운영체제의 압축 파일을 다운로드합니다.  

**Linux**

```bash
tar -xzf wterm-2.0.1-linux.tar.gz
cd wterm-2.0.1-linux && ./install.sh
```

**macOS**

```bash
unzip wterm-2.0.1-macos.zip
cd wterm-2.0.1-macos && ./install.sh
```

압축을 풀었다면 해당 폴더에서 `./install.sh`를 실행합니다.

처음 설치 시 로그인 비밀번호를 등록합니다.
[비밀번호를 변경](docs/configuration.md#로그인-비밀번호-변경)하려면 `./install.sh --set-password` 명령어를 사용합니다.

필요 시 [부팅 시 자동 시작](docs/operations.md#부팅-시-자동-시작)을 설정할 수 있습니다.

업데이트가 필요한 경우 사이드바에서 버전을 눌러 신규 버전을 확인합니다.  
또는 터미널에서 `./update.sh`로 [설치하고 복구](docs/operations.md#업데이터)할 수 있습니다.

**W-Term은 실행 계정의 권한으로 명령을 실행합니다.**  
다른 기기에서는 [내부망이나 VPN에서만 접속](docs/security.md)을 권장합니다.

[연결과 파일 전송](docs/connections.md) · [전체 문서](docs/README.md)

## 라이선스

W-Term은 [MIT 라이선스](LICENSE)를 따릅니다.
