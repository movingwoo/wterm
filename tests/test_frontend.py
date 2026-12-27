"""빌드 단계 없는 프론트엔드의 벤더 연결을 고정한다.

브라우저 렌더링은 release-checklist에서 보지만, 전역 스크립트의 버전이나 순서가
틀리면 화면을 보기 전에도 확정적으로 실패하므로 소스 수준에서 먼저 잡는다.
"""

import hashlib
import re
from pathlib import Path


ROOT = Path(__file__).parents[1]


def test_vendored_xterm_releases():
    # npm 배포 파일에는 버전 주석이 없으므로 JS와 CSS 원본의 SHA-256을 고정한다.
    releases = {
        "`@xterm/xterm` 6.0.0": {
            "xterm.js": "14903579ff54664cd72f8e8699e6961a6272c21863ec1c3b118cdc8af5d4a972",
            "xterm.css": "854a7c0fb70e8b1a083c16797ab827299fb18744f5ad34f227b48337e33293c6",
        },
        "`@xterm/addon-fit` 0.11.0": {
            "addon-fit.js": "ba3ea256ce0620a0992a197d6c9baea64823fc93d8da07a9e366ca9943c18527",
        },
        "`@xterm/addon-search` 0.16.0": {
            "addon-search.js": "7bc1b8c7b3549411f6f6f779524c4ded6ca621fd80d64b40a70ae7c78aefbf55",
        },
    }
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text()
    for release, files in releases.items():
        assert release in notices
        for name, digest in files.items():
            data = (ROOT / "static" / "vendor" / name).read_bytes()
            assert hashlib.sha256(data).hexdigest() == digest, name


def test_xterm_and_addons_load_before_app():
    index = (ROOT / "static" / "index.html").read_text()
    app = (ROOT / "static" / "app.js").read_text()

    assert "/static/vendor/xterm.css" in index
    for addon in ("addon-fit", "addon-search"):
        assert (
            index.index("/static/vendor/xterm.js")
            < index.index(f"/static/vendor/{addon}.js")
            < index.index("/static/app.js")
        )
    assert "new FitAddon.FitAddon()" in app
    assert "new SearchAddon.SearchAddon()" in app


def test_project_status_uses_push_without_browser_polling():
    app = (ROOT / "static" / "app.js").read_text()
    status = (ROOT / "static" / "modules" / "project-status.js").read_text()
    index = (ROOT / "static" / "index.html").read_text()

    assert 'new WebSocket(`${proto}://${location.host}/api/projects/ws`)' in status
    assert 'type="module" src="/static/app.js"' in index
    assert 'from "./modules/project-status.js"' in app
    for source in (app, status):
        assert 'fetch("/api/projects")' not in source
        assert "setInterval(" not in source


def test_project_sidebar_is_an_es_module_boundary():
    app = (ROOT / "static" / "app.js").read_text()
    sidebar = (ROOT / "static" / "modules" / "project-sidebar.js").read_text()

    assert 'from "./modules/project-sidebar.js"' in app
    assert "export function createProjectSidebar" in sidebar
    assert "endingKeys" in sidebar
    assert 'className = "shell-row"' in sidebar


def test_theme_and_key_bar_are_es_module_boundaries():
    app = (ROOT / "static" / "app.js").read_text()
    theme = (ROOT / "static" / "modules" / "theme.js").read_text()
    key_bar = (ROOT / "static" / "modules" / "key-bar.js").read_text()

    assert 'from "./modules/theme.js"' in app
    assert "export function createThemeController" in theme
    assert 'const storageKey = "wterm.theme"' in theme
    assert 'from "./modules/key-bar.js"' in app
    assert "export function createKeyBar" in key_bar
    assert 'const storageKey = "wterm.terminal.fontSize"' in key_bar


def test_connection_editor_offers_only_shell_and_file_methods():
    index = (ROOT / "static" / "index.html").read_text()
    assert re.findall(r'name="method" value="([^"]+)"', index) == ["ssh", "sftp", "shell"]
    assert 'name="start"' not in index
