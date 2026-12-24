// 브라우저가 명령을 거부하면 단축키나 기본 메뉴로 다시 복사할 수 있다.
export function requestBrowserCopy() {
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  }
}

/* 전체 화면 프로그램의 선택 표시만으로는 브라우저의 copy 이벤트에 텍스트가 없다.
 * 클릭은 프로그램에 전달하고 드래그는 xterm의 기본 선택기로 처리한다. */
export function installTerminalSelection(term, mac) {
  const root = term.element;
  const events = new AbortController();
  const capture = { capture: true, signal: events.signal };
  let pending;

  // term.open()에서 등록한 xterm의 copy 리스너가 먼저 선택 내용을 채우고
  // preventDefault()를 부른다. 그 전에 선택을 지우면 늦게 온 복사가 비어 버린다.
  if (!mac) root.addEventListener("copy", event => {
    if (event.clipboardData && event.defaultPrevented && term.hasSelection()) term.clearSelection();
  }, { signal: events.signal });

  root.addEventListener("mousedown", down => {
    if (!down.isTrusted || down.shiftKey || down.altKey ||
        down.metaKey || down.ctrlKey || !down.target.closest(".xterm-screen")) return;
    const contextMenu = down.button === 2 && term.hasSelection();
    if (down.button !== 0 && !contextMenu) return;
    if (term.buffer.active.type !== "alternate" ||
        !["any", "drag"].includes(term.modes.mouseTrackingMode)) return;

    down.preventDefault();
    down.stopImmediatePropagation();
    term.focus();
    pending?.abort();
    pending = new AbortController();
    const options = { capture: true, signal: pending.signal };
    // 누른 곳부터 선택하도록 첫 이동에서 원래 좌표의 mousedown을 넘긴다.
    // 이동이 없으면 실제 mouseup 직전에 일반 클릭의 시작을 넘긴다.
    function start(select) {
      pending.abort();
      root.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true, cancelable: true, view: window, detail: down.detail,
        clientX: down.clientX, clientY: down.clientY, button: down.button, buttons: down.buttons,
        altKey: select && mac, shiftKey: select && !mac,
      }));
    }
    // 더블클릭과 세 번 클릭은 xterm에서 단어와 줄을 선택한다. 선택 후 우클릭도
    // 프로그램에 보내면 복사 메뉴가 뜨기 전에 xterm이 선택을 지워 버린다.
    if (contextMenu || down.detail === 2 || down.detail === 3) return start(true);
    document.addEventListener("mousemove", move => {
      if (!(move.buttons & 1)) return pending.abort();
      if (Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) >= 3) start(true);
    }, options);
    document.addEventListener("mouseup", up => {
      if (up.button === 0) start(false);
    }, options);
    window.addEventListener("blur", () => pending.abort(), options);
  }, capture);

  // 1003 모드의 단순 포인터 이동도 xterm에서는 입력으로 취급되어 선택이 풀린다.
  root.addEventListener("mousemove", event => {
    if (!event.buttons && term.hasSelection() && term.modes.mouseTrackingMode === "any") {
      event.stopImmediatePropagation();
    }
  }, capture);
  return () => {
    pending?.abort();
    events.abort();
  };
}

function visibleText(term) {
  const buffer = term.buffer.active;
  let text = "";
  for (let row = 0; row < term.rows; row++) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (!line) break;
    if (row && !line.isWrapped) text += "\n";
    const wraps = row + 1 < term.rows && buffer.getLine(buffer.viewportY + row + 1)?.isWrapped;
    text += line.translateToString(!wraps);
  }
  return text.trimEnd();
}

export function createCopyDialog(dialog) {
  const field = dialog.querySelector("textarea");
  const hint = dialog.querySelector("p");
  function selectAll() {
    field.focus();
    field.select();
  }
  function close() {
    dialog.close();
    field.value = "";
  }
  dialog.oncancel = close;
  dialog.querySelector(".dismiss").onclick = close;
  dialog.querySelector(".select-all").onclick = selectAll;
  dialog.querySelector(".copy-selected").onclick = () => {
    if (field.selectionStart === field.selectionEnd) {
      hint.textContent = "복사할 부분을 먼저 선택하세요.";
      return;
    }
    field.focus();
    // 사용자 클릭에서만 브라우저의 복사 명령을 실행한다. 클립보드를 읽지 않는다.
    if (requestBrowserCopy()) return close();
    // 브라우저 기본 메뉴로 복사할 수 있다.
    hint.textContent = "선택한 글자의 기본 메뉴에서 복사를 누르세요.";
  };
  return {
    close,
    open(term) {
      if (!term) return;
      field.value = term.getSelection() || visibleText(term);
      hint.textContent = "필요한 부분을 드래그하거나 길게 눌러 선택하세요.";
      dialog.showModal();
      selectAll();
    },
  };
}
