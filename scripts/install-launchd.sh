#!/usr/bin/env bash
# W-Term을 macOS 부팅 시 자동 기동하는 LaunchDaemon으로 등록한다.
#
#   sudo ./scripts/install-launchd.sh              설치
#   sudo ./scripts/install-launchd.sh --uninstall   제거
#
# LaunchAgent가 아니라 LaunchDaemon + UserName을 쓰는 이유:
#   LaunchAgent는 "로그인 시"에만 뜬다. 재부팅 후 물리적으로 로그인해야 서버가
#   올라온다면 원격 접속 용도로는 쓸모가 없다. LaunchDaemon은 부팅 시 뜨고,
#   UserName 지정으로 root가 아닌 해당 사용자 권한으로 실행된다.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_LABEL="com.wterm.server"
DAEMON_DIR="/Library/LaunchDaemons"

if [ "$(uname -s)" != "Darwin" ]; then
    echo "오류: 이 스크립트는 macOS용입니다. 리눅스에서는 scripts/install-systemd.sh를 쓰세요." >&2
    exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
    echo "오류: sudo로 실행하세요 — sudo $0 $*" >&2
    exit 1
fi

# sudo 아래에서 실제 사용자를 알아낸다. 이 사용자 권한으로 데몬이 돈다.
RUN_USER="${SUDO_USER:-}"
if [ -z "$RUN_USER" ] || [ "$RUN_USER" = "root" ]; then
    echo "오류: 일반 사용자 계정에서 sudo로 실행해야 합니다 (SUDO_USER 필요)." >&2
    exit 1
fi
RUN_HOME="$(eval echo "~$RUN_USER")"

unload_server() {
    launchctl bootout "system/$SERVER_LABEL" 2>/dev/null \
        || launchctl unload "$DAEMON_DIR/$SERVER_LABEL.plist" 2>/dev/null \
        || true
}

if [ "${1:-}" = "--uninstall" ]; then
    unload_server
    rm -f "$DAEMON_DIR/$SERVER_LABEL.plist"
    echo "제거됨: $SERVER_LABEL"
    echo
    echo "서버는 아직 떠 있을 수 있습니다. 완전히 내리려면: $REPO_DIR/stop.sh"
    exit 0
fi

# ── 서버 데몬 ────────────────────────────────────────────────────────
# 압축을 푼 새 경로에 서비스를 재등록할 때는 start.sh가 아직 logs를 만들지 않았다.
sudo -u "$RUN_USER" mkdir -p -m 700 "$REPO_DIR/logs"

# LaunchDaemon은 로그인 셸을 거치지 않아 PATH가 최소값(/usr/bin:/bin:...)이다.
# 서버가 실행하는 SSH 클라이언트와 셸에서 쓸 명령의 검색 경로를 명시한다.
DAEMON_PATH="$RUN_HOME/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

cat > "$DAEMON_DIR/$SERVER_LABEL.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$SERVER_LABEL</string>
    <key>UserName</key>
    <string>$RUN_USER</string>
    <key>WorkingDirectory</key>
    <string>$REPO_DIR</string>
    <key>ProgramArguments</key>
    <array>
        <string>$REPO_DIR/.venv/bin/python</string>
        <string>-m</string>
        <string>server</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>$DAEMON_PATH</string>
        <key>HOME</key>
        <string>$RUN_HOME</string>
        <key>LANG</key>
        <string>ko_KR.UTF-8</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <!-- 비정상 종료일 때만 재기동. stop.sh(SIGTERM → 정상 종료)로 내린 서버를
         launchd가 곧바로 되살리지 않게 하려는 것.
         중복 기동 거부(종료 코드 3)도 재기동 대상이다 — 재기동이 늦게 죽는 이전
         프로세스와 겹쳤을 때 ThrottleInterval(기본 10초) 뒤 다시 붙으라는 뜻이고,
         그것이 원하는 동작이다. -->
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>StandardOutPath</key>
    <string>$REPO_DIR/logs/wterm.out</string>
    <key>StandardErrorPath</key>
    <string>$REPO_DIR/logs/wterm.out</string>
</dict>
</plist>
EOF

chown root:wheel "$DAEMON_DIR/$SERVER_LABEL.plist"
chmod 644 "$DAEMON_DIR/$SERVER_LABEL.plist"

# ── 로드 ─────────────────────────────────────────────────────────────
# 기존에 수동으로 띄운 서버가 있으면 포트가 겹치므로 먼저 내린다.
if [ -f "$REPO_DIR/logs/wterm.pid" ]; then
    echo "==> 실행 중인 서버를 먼저 내립니다."
    sudo -u "$RUN_USER" "$REPO_DIR/stop.sh" || true
fi

unload_server
launchctl bootstrap system "$DAEMON_DIR/$SERVER_LABEL.plist" \
    || launchctl load "$DAEMON_DIR/$SERVER_LABEL.plist"
echo "설치 및 로드됨: $SERVER_LABEL"

cat <<EOF

==> 완료. 이제 부팅 시 자동으로 기동합니다 (로그인 불필요).

  상태 확인   sudo launchctl print system/$SERVER_LABEL | head -20
  재시작      $REPO_DIR/stop.sh && sudo $REPO_DIR/start.sh
  중지        $REPO_DIR/stop.sh
  등록 해제   sudo launchctl bootout system/$SERVER_LABEL   (부팅 시에도 안 뜸)
  로그        $REPO_DIR/logs/wterm.out
  제거        sudo $0 --uninstall

주의: 코드를 수정한 뒤에는 재시작해야 반영됩니다 (reload 미사용).
      start.sh가 launchd를 통해 띄우므로 root가 필요합니다. kickstart -k는
      쓰지 마세요 — SIGTERM 경로를 건너뛰어 PTY 세션이 살아남습니다.
EOF
