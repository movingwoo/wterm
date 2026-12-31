import { imagePathAt, installImageTap } from "./image-link.js";

// 브라우저가 명령을 거부하면 단축키나 기본 메뉴로 다시 복사할 수 있다.
export function requestBrowserCopy() {
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  }
}

const MULTI_CLICK_MS = 500;

// xterm 6의 스크롤백은 브라우저의 기본 스크롤 영역이 아니다. 한 손가락으로
// 세로로 밀 때만 이동 거리를 행으로 바꾸고 탭과 두 손가락 제스처는 그대로 둔다.
function installTouchScroll(term, screen, signal) {
  const canScroll = () => term.buffer.active.type === "normal" && term.buffer.active.baseY > 0 &&
    term.modes.mouseTrackingMode === "none";
  let swipe;
  const reset = () => { swipe = null; };

  screen.addEventListener("touchstart", event => {
    reset();
    if (event.touches.length !== 1 || !canScroll()) return;
    const { clientX: x, clientY: y } = event.touches[0];
    const height = screen.getBoundingClientRect().height / term.rows;
    if (height > 0) swipe = { x, y, height, vertical: false };
  }, { passive: true, signal });
  screen.addEventListener("touchmove", event => {
    if (!swipe) return;
    if (event.touches.length !== 1 || !canScroll()) return reset();
    const { clientX, clientY } = event.touches[0];
    const dy = swipe.y - clientY;
    if (!swipe.vertical) {
      const dx = Math.abs(swipe.x - clientX);
      if (Math.max(dx, Math.abs(dy)) < 8) return;
      if (dx >= Math.abs(dy)) return reset();
      swipe.vertical = true;
    }
    event.preventDefault();
    // 한 행에 못 미친 거리는 다음 이동에 더한다. 느리게 밀어도 스크롤된다.
    const rows = Math.trunc(dy / swipe.height);
    if (rows) {
      swipe.y -= rows * swipe.height;
      term.scrollLines(rows);
    }
  }, { passive: false, signal });
  screen.addEventListener("touchend", reset, { signal });
  screen.addEventListener("touchcancel", reset, { signal });
}

/* 전체 화면 프로그램의 선택 표시만으로는 브라우저의 copy 이벤트에 텍스트가 없다.
 * 클릭은 프로그램에 전달하고 드래그는 xterm의 기본 선택기로 처리한다. */
export function installTerminalSelection(term, mac, openImage) {
  const root = term.element;
  const screen = root.querySelector(".xterm-screen");
  const events = new AbortController();
  const capture = { capture: true, signal: events.signal };
  installImageTap(term, openImage, events.signal);
  let pendingDrag;
  let pendingClick;
  let deferredFit;

  function resumeFit() {
    deferredFit?.();
    deferredFit = null;
  }

  function tracksMouse() {
    return term.buffer.active.type === "alternate" &&
      ["any", "drag"].includes(term.modes.mouseTrackingMode);
  }

  function cancelClick() {
    if (!pendingClick) return;
    clearTimeout(pendingClick.timer);
    pendingClick = null;
    resumeFit();
  }

  function cancelGesture() {
    pendingDrag?.abort();
    cancelClick();
  }

  function sendClick() {
    if (!pendingClick) return;
    const { down, up, origin } = pendingClick;
    cancelClick();
    if (!tracksMouse() || document.activeElement !== term.textarea) return;
    // 실제 mouseup이 이미 끝났으므로 누름과 뗌을 원래 좌표로 함께 전달한다.
    // 클릭을 보류하는 동안 키 바가 나타나 창이 움직여도 터미널 안의 위치는 같다.
    const current = screen.getBoundingClientRect();
    for (const event of [down, up]) {
      root.dispatchEvent(new MouseEvent(event.type, {
        bubbles: true, cancelable: true, view: window, detail: event.detail,
        clientX: event.clientX - origin.left + current.left,
        clientY: event.clientY - origin.top + current.top,
        button: event.button, buttons: event.buttons,
        altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey,
      }));
    }
  }

  // 다음 입력과 순서가 바뀌거나 다른 탭으로 옮긴 뒤 클릭이 실행되지 않게 한다.
  root.addEventListener("keydown", sendClick, capture);
  root.addEventListener("wheel", sendClick, capture);
  installTouchScroll(term, screen, events.signal);
  root.addEventListener("blur", cancelGesture, capture);
  window.addEventListener("blur", cancelGesture, { signal: events.signal });

  // term.open()에서 등록한 xterm의 copy 리스너가 먼저 선택 내용을 채우고
  // preventDefault()를 부른다. 그 전에 선택을 지우면 늦게 온 복사가 비어 버린다.
  if (!mac) root.addEventListener("copy", event => {
    if (event.clipboardData && event.defaultPrevented && term.hasSelection()) term.clearSelection();
  }, { signal: events.signal });

  root.addEventListener("mousedown", down => {
    if (!down.isTrusted) return;
    const plain = !down.shiftKey && !down.altKey && !down.metaKey && !down.ctrlKey;
    const multiClick = plain && down.button === 0 && (down.detail === 2 || down.detail === 3);
    if (multiClick) cancelClick();
    else sendClick();
    if (!plain || !down.target.closest(".xterm-screen")) return;
    const image = down.button === 0 && !multiClick && imagePathAt(term, down);
    if (!image && !tracksMouse()) return;
    const contextMenu = down.button === 2 && term.hasSelection();
    if (down.button !== 0 && !contextMenu) return;

    down.preventDefault();
    down.stopImmediatePropagation();
    const origin = screen.getBoundingClientRect();
    term.focus();
    pendingDrag?.abort();
    pendingDrag = new AbortController();
    pendingDrag.signal.addEventListener("abort", resumeFit, { once: true });
    const options = { capture: true, signal: pendingDrag.signal };
    // 누른 곳부터 선택하도록 첫 이동에서 원래 좌표의 mousedown을 넘긴다.
    function startSelection() {
      pendingDrag.abort();
      // 일반 셸의 Shift+클릭은 새 선택이 아니라 기존 선택을 확장한다.
      const force = term.modes.mouseTrackingMode !== "none";
      root.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true, cancelable: true, view: window, detail: down.detail,
        clientX: down.clientX, clientY: down.clientY, button: down.button, buttons: down.buttons,
        altKey: force && mac, shiftKey: force && !mac,
      }));
    }
    // 더블클릭과 세 번 클릭은 xterm에서 단어와 줄을 선택한다. 선택 후 우클릭도
    // 프로그램에 보내면 복사 메뉴가 뜨기 전에 xterm이 선택을 지워 버린다.
    if (contextMenu || multiClick) return startSelection();
    document.addEventListener("mousemove", move => {
      if (!(move.buttons & 1)) return pendingDrag.abort();
      if (Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) >= 3) startSelection();
    }, options);
    document.addEventListener("mouseup", up => {
      if (up.button !== 0) return;
      pendingDrag.abort();
      if (image) {
        if (up.isTrusted && imagePathAt(term, up) === image) openImage(image);
        return;
      }
      // 이동이 없을 때 실제 mouseup 직전에 일반 클릭의 시작을 넘기면
      // 두 번째 클릭 전에 화면이 바뀔 수 있어 두 이벤트 모두 잠시 보류한다.
      pendingClick = { down, up, origin, timer: setTimeout(sendClick, MULTI_CLICK_MS) };
    }, options);
  }, capture);

  // 1003 모드의 단순 포인터 이동도 xterm에서는 입력으로 취급되어 선택이 풀린다.
  root.addEventListener("mousemove", event => {
    if (!event.buttons) root.classList.toggle("image-hover", !!imagePathAt(term, event));
    if (!event.buttons && term.hasSelection() && term.modes.mouseTrackingMode === "any") {
      event.stopImmediatePropagation();
    }
  }, capture);
  return {
    // xterm은 현재 행 수를 넘는 클릭을 마지막 행으로 제한한다. 클릭 판정이
    // 끝나면 다음 프레임에서 최신 크기로 한 번만 맞춘다.
    deferFit(scheduleFit) {
      if (!pendingClick && (!pendingDrag || pendingDrag.signal.aborted)) return false;
      deferredFit = scheduleFit;
      return true;
    },
    dispose() {
      deferredFit = null;
      cancelGesture();
      events.abort();
    },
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
