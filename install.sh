#!/usr/bin/env bash
# W-Term을 실행할 일반 사용자 계정으로 설치한다. 서비스 등록과 기동은 별도다.
set -euo pipefail
cd -- "$(dirname "$0")"
umask 077

usage() {
    echo "사용법: ./install.sh                 가상환경과 의존성 설치, 최초 로그인 비밀번호 설정"
    echo "        ./install.sh --set-password  로그인 비밀번호만 설정하거나 변경"
}

if [[ $# -gt 0 ]]; then
    if [[ $# -eq 1 && ( $1 == --help || $1 == -h ) ]]; then
        usage
        exit 0
    elif [[ $# -ne 1 || $1 != --set-password ]]; then
        usage >&2
        exit 2
    fi
fi

if [[ $EUID -eq 0 ]]; then
    echo "오류: sudo 없이 W-Term을 실행할 일반 사용자로 설치하세요." >&2
    exit 1
fi

if [[ $# -eq 0 ]]; then
    if command -v uv >/dev/null 2>&1; then
        uv=uv
    elif [[ -x "$HOME/.local/bin/uv" ]]; then
        uv="$HOME/.local/bin/uv"
    else
        echo "uv를 먼저 설치하세요. https://docs.astral.sh/uv/getting-started/installation/" >&2
        exit 1
    fi

    if [[ ! -e .venv && ! -L .venv ]]; then
        "$uv" venv --python 3.10 .venv
    elif [[ ! -x .venv/bin/python || ! -f .venv/pyvenv.cfg ]]; then
        echo "오류: 기존 .venv가 올바른 가상환경인지 확인하세요." >&2
        exit 1
    fi
    "$uv" pip install --python .venv/bin/python -r requirements.txt
elif [[ ! -x .venv/bin/python ]]; then
    echo "먼저 ./install.sh로 W-Term을 설치하세요." >&2
    exit 1
fi

exec .venv/bin/python -m scripts.setup_password "$@"
