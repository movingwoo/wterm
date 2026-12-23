#!/usr/bin/env bash
# 서버를 재시작할 수 있으므로 W-Term 바깥의 터미널에서 실행한다.
set -euo pipefail
cd -- "$(dirname "$0")"
umask 077
if [[ $EUID -eq 0 ]]; then
    echo "오류: sudo 없이 W-Term 설치 계정으로 실행하세요." >&2
    exit 1
fi
if [[ ! -x .venv/bin/python ]]; then
    echo "먼저 ./install.sh로 W-Term을 설치하세요." >&2
    exit 1
fi
exec .venv/bin/python -B -m scripts.update "$@"
