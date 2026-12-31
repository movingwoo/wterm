# W-Term 문서

처음이라면 [설치와 첫 연결](../README.md)에서 시작하세요. 같은 컴퓨터에서 로컬 셸이 열리면
원격 서버를 등록하거나 다른 기기에서도 접속할 수 있도록 설정하세요.

## 사용하기

| 하려는 일 | 안내 |
| --- | --- |
| 원격 서버에 접속하고 파일 관리하기 | [연결 추가와 복제](connections.md#연결-추가와-복제) · [서버 지문 확인](connections.md#첫-접속과-서버-지문) · [파일 전송](connections.md#파일-전송) · [원격 파일 관리](connections.md#원격-파일-관리) |
| 작업 중인 셸로 돌아가기 | [탭과 세션](connections.md#탭과-세션) · [단축키와 모바일 입력](connections.md#단축키와-모바일-입력) |
| 여러 창에 셸과 파일 탭 배치하기 | [화면 분할과 탭 이동](connections.md#화면-분할) |
| Codex 이미지 링크나 원격 그림 파일 열기 | [이미지 미리보기](connections.md#이미지-미리보기) |
| 비밀번호나 접속 주소 바꾸기 | [로그인 비밀번호 변경](configuration.md#로그인-비밀번호-변경) · [서버 설정](configuration.md#서버-설정) |

## 배포하고 운영하기

[버전별 변경 이력](../CHANGELOG.md)을 확인하고 [설치 방식에 맞게 업데이트](operations.md#기존-설치-업데이트)하세요.
업데이터를 사용한다면 [백업과 복구 방법](operations.md#업데이터)도 확인하세요.
W-Term이 직접 HTTPS를 처리했다면 [웹서버로 전환](reverse-proxy.md#기존-자체-https에서-전환)해야 합니다.

1. [접근 범위와 계정 권한](security.md)을 확인하고 [앞단 웹서버에서 HTTPS와 WebSocket 전달](reverse-proxy.md)을 설정하세요.
2. 계속 켜 둘 서버라면 [부팅 시 자동 시작](operations.md#부팅-시-자동-시작)을 설정하세요.
3. [배포 점검표](release-checklist.md#배포-전-확인)로 로그인, 원격 셸 입력, 파일 전송을 확인하세요.

문제가 생기면 [증상별 점검](operations.md#증상별-점검), [프록시 확인](reverse-proxy.md#연결-확인),
[감사 로그와 사고 대응](security.md#감사-로그)을 참고하세요.

## 개발과 검증

- [구조와 API, 테스트 실행](development.md) · [개발 규칙과 세션 동작](../AGENTS.md)
- [배포 파일 생성과 설치 검사](development.md#배포-파일-생성과-설치-검사) · [릴리즈 절차](release-checklist.md#릴리즈-절차) · [출시 전 브라우저 점검](release-checklist.md#브라우저-검사-준비)
- [2.1.0 릴리즈 후보 검증](verification.md#210-릴리즈-후보-검증) · [이전 설치 파일 검증](verification.md#설치-파일-검증) · [한글 입력과 브라우저 검증 기록](verification.md#한글-입력-문제) · [SSH·SFTP 전송 실험](ssh-sftp-experiment.md)
- [라이선스](../LICENSE) · [외부 구성 요소 고지](../THIRD_PARTY_NOTICES.md)
