#!/usr/bin/env bash
# 서버를 재시작할 수 있으므로 W-Term 바깥의 터미널에서 실행한다.
set -euo pipefail
cd -- "$(dirname "$0")"
umask 077
if [[ $EUID -eq 0 ]]; then
    echo "오류: sudo 없이 W-Term 설치 계정으로 실행하세요." >&2
    exit 1
fi
# 교체 중에는 현재 가상환경이나 Python 모듈이 일부만 남을 수 있다.
# 백업으로 옮긴 인터프리터와 그 버전의 코드만 함께 사용한다.
pending=data/updates/pending
if [[ -f "$pending" ]]; then
    if [[ -L data || -L data/updates || -L "$pending" ]] ||
       ! IFS= read -r name < "$pending" || [[ ! $name =~ ^backup-[a-z0-9_]+$ ]]; then
        echo "업데이트 복구 기록을 확인하세요." >&2
        exit 1
    fi
    backup="data/updates/$name"
    if [[ -L "$backup" || -L "$backup/.venv" ]]; then
        echo "업데이트 백업 경로를 확인하세요." >&2
        exit 1
    fi
    if [[ -d "$backup/.venv" ]]; then
        cd -- "$backup"
    fi
fi
if [[ ! -x .venv/bin/python ]]; then
    echo "먼저 ./install.sh로 W-Term을 설치하세요." >&2
    exit 1
fi
exec .venv/bin/python -E -s -B -m scripts.update "$@"
