#!/usr/bin/env bash
# W-Term을 리눅스 부팅 시 자동 기동하는 systemd 서비스로 등록한다.
# scripts/install-launchd.sh(macOS)의 1:1 대응물이다.
#
#   sudo ./scripts/install-systemd.sh              설치
#   sudo ./scripts/install-systemd.sh --uninstall   제거
#
# 사용자 유닛(systemd --user)이 아니라 시스템 유닛 + User=를 쓰는 이유:
#   사용자 유닛은 그 사용자의 로그인 세션이 있어야 뜬다. loginger(linger)를
#   켜면 부팅 시에도 뜨지만, 설정이 사용자 계정 상태에 숨어 있어 "왜 안 떴는지"를
#   추적하기 어렵다. 시스템 유닛 + User=는 launchd의 LaunchDaemon + UserName과
#   같은 모양이라 두 플랫폼의 운영 방법이 갈리지 않는다. root로 돌지도 않는다.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_UNIT="wterm.service"
UNIT_DIR="/etc/systemd/system"

if [ "$(uname -s)" != "Linux" ]; then
    echo "오류: 이 스크립트는 리눅스용입니다. macOS에서는 scripts/install-launchd.sh를 쓰세요." >&2
    exit 1
fi

if ! command -v systemctl >/dev/null 2>&1; then
    echo "오류: systemctl이 없습니다 (systemd가 아닌 시스템)." >&2
    exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
    echo "오류: sudo로 실행하세요 — sudo $0 $*" >&2
    exit 1
fi

# sudo 아래에서 실제 사용자를 알아낸다. 이 사용자 권한으로 서비스가 돈다.
RUN_USER="${SUDO_USER:-}"
if [ -z "$RUN_USER" ] || [ "$RUN_USER" = "root" ]; then
    echo "오류: 일반 사용자 계정에서 sudo로 실행해야 합니다 (SUDO_USER 필요)." >&2
    exit 1
fi
RUN_HOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"
if [ -z "$RUN_HOME" ] || [ ! -d "$RUN_HOME" ]; then
    echo "오류: $RUN_USER의 홈 디렉터리를 찾을 수 없습니다." >&2
    exit 1
fi

if [ "${1:-}" = "--uninstall" ]; then
    systemctl disable --now "$SERVER_UNIT" >/dev/null 2>&1 || true
    rm -f "$UNIT_DIR/$SERVER_UNIT"
    echo "제거됨: $SERVER_UNIT"
    systemctl daemon-reload
    echo
    echo "서버는 아직 떠 있을 수 있습니다. 완전히 내리려면: $REPO_DIR/stop.sh"
    exit 0
fi

# ── 로그 디렉터리 ────────────────────────────────────────────────────
# StandardOutput=append: 는 파일은 만들어주지만 디렉터리는 만들지 않는다.
mkdir -p "$REPO_DIR/logs"
chown "$RUN_USER" "$REPO_DIR/logs"

# systemd 240 미만에는 append:가 없다. 그때는 저널로 보낸다 (journalctl -u wterm).
SYSTEMD_VER="$(systemctl --version | head -n1 | awk '{print $2}')"
if [ "${SYSTEMD_VER%%[!0-9]*}" -ge 240 ] 2>/dev/null; then
    SERVER_LOG_OUT="append:$REPO_DIR/logs/wterm.out"
else
    echo "==> systemd $SYSTEMD_VER: append: 미지원 — 로그를 저널로 보냅니다."
    SERVER_LOG_OUT="journal"
fi

# ── 서버 유닛 ────────────────────────────────────────────────────────
# 시스템 유닛은 로그인 셸을 거치지 않아 PATH가 최소값이다. 서버가 실행하는 SSH 클라이언트와
# 셸에서 쓸 명령의 검색 경로를 명시한다 (launchd 쪽과 같은 이유).
DAEMON_PATH="$RUN_HOME/.local/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"

cat > "$UNIT_DIR/$SERVER_UNIT" <<EOF
[Unit]
Description=W-Term web terminal
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$REPO_DIR
ExecStart="$REPO_DIR/.venv/bin/python" -m server
Environment=PATH=$DAEMON_PATH
Environment=HOME=$RUN_HOME
Environment=LANG=ko_KR.UTF-8
# 비정상 종료일 때만 재기동. stop.sh(SIGTERM → 종료 코드 0)로 내린 서버를
# systemd가 곧바로 되살리지 않게 하려는 것 —
# launchd의 KeepAlive{SuccessfulExit:false}와 같은 의도다.
Restart=on-failure
# 중복 기동 거부(종료 코드 3)도 여기서 재시도된다 — 재기동이 늦게 죽는 이전
# 프로세스와 겹쳤을 때 10초 뒤 다시 붙으라는 뜻이고, 그것이 원하는 동작이다.
# 간격이 10초라 systemd 기본 시작 제한(10초에 5회)에도 걸리지 않는다.
RestartSec=10
# 서버는 SIGTERM을 받으면 PTY 세션을 SIGHUP→SIGTERM→SIGKILL 순서로, 합계 최대
# 10초 안에 회수한 뒤 종료한다. 그 시간을 못 기다리고 systemd가 SIGKILL을 보내면
# 비정상 종료가 되어 Restart=on-failure에 걸린다. 세션 회수 상한보다 넉넉히 잡는다.
TimeoutStopSec=60
StandardOutput=$SERVER_LOG_OUT
StandardError=$SERVER_LOG_OUT

[Install]
WantedBy=multi-user.target
EOF
chmod 644 "$UNIT_DIR/$SERVER_UNIT"

# ── 로드 ─────────────────────────────────────────────────────────────
# 기존에 수동으로 띄운 서버가 있으면 포트가 겹치므로 먼저 내린다.
if [ -f "$REPO_DIR/logs/wterm.pid" ]; then
    echo "==> 실행 중인 서버를 먼저 내립니다."
    sudo -u "$RUN_USER" "$REPO_DIR/stop.sh" || true
fi

systemctl daemon-reload
systemctl enable --now "$SERVER_UNIT"
echo "설치 및 기동됨: $SERVER_UNIT"

cat <<EOF

==> 완료. 이제 부팅 시 자동으로 기동합니다 (로그인 불필요).

  상태 확인   systemctl status $SERVER_UNIT
  재시작      sudo systemctl restart $SERVER_UNIT   (또는 $REPO_DIR/stop.sh && sudo $REPO_DIR/start.sh)
  중지        $REPO_DIR/stop.sh   (또는 sudo systemctl stop $SERVER_UNIT)
  로그        $REPO_DIR/logs/wterm.out  (또는 journalctl -u $SERVER_UNIT)
  제거        sudo $0 --uninstall

주의: 코드를 수정한 뒤에는 restart해야 반영됩니다 (reload 미사용).
EOF
