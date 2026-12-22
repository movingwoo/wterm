/* WebKit #274700, xterm.js #6084. 일부 한글 키보드는 composition 이벤트 없이
 * textarea의 마지막 음절을 여러 번 바꾼다. 바뀔 수 있는 끝 한 글자는 브라우저에
 * 남겨 두고, 앞부분만 xterm의 공개 입력 API로 보낸다. 자모를 직접 조립하지 않는다. */
const hangul = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/;

export function installWebkitIme(term) {
  const ua = navigator.userAgent;
  if (!/AppleWebKit/.test(ua) || /Chrome\/|Chromium\/|Android/.test(ua)) return;
  const field = term.textarea;
  const host = term.element;
  const screen = host.querySelector(".xterm-screen");
  const preview = document.createElement("span");
  preview.className = "ime-preview";
  preview.setAttribute("aria-hidden", "true");
  preview.hidden = true;
  screen.append(preview);
  let composing = false;
  let pending = "";
  let offset = 0;

  function paint() {
    preview.textContent = pending;
    preview.hidden = !pending;
    if (!pending) return;
    const { cursorX, cursorY } = term.buffer.active;
    preview.style.left = Math.min(cursorX, term.cols - 2) / term.cols * 100 + "%";
    preview.style.top = cursorY / term.rows * 100 + "%";
    preview.style.fontSize = term.options.fontSize + "px";
    preview.style.lineHeight = screen.clientHeight / term.rows + "px";
  }

  function clear() {
    if (pending) field.value = "";
    pending = "";
    offset = 0;
    paint();
  }

  function flush() {
    const text = pending;
    clear();
    if (text) term.input(text, true);
  }

  const events = new AbortController();
  function capture(type, listener) {
    host.addEventListener(type, event => {
      if (event.target === field) listener(event);
    }, { capture: true, signal: events.signal });
  }
  capture("compositionstart", () => {
    flush();
    composing = true;
  });
  capture("compositionend", () => { composing = false; });
  capture("blur", flush);
  capture("paste", flush);
  function onKey(event) {
    if (composing || event.isComposing) return;
    // iPad 화면 키보드는 229 없이 자모를 keydown·keypress로 먼저 보낼 수 있다.
    // xterm으로 자모를 보내거나 이전 글자를 확정하지 않고 textarea의 기본 편집을
    // 허용한다. 교체가 끝난 글자는 아래 input 처리기에서만 전달한다.
    if (!event.ctrlKey && !event.altKey && !event.metaKey &&
        (hangul.test(event.key) || hangul.test(String.fromCharCode(event.charCode)))) {
      event.stopImmediatePropagation();
      return;
    }
    if (event.type === "keypress") return;
    if (event.keyCode === 229) {
      // xterm의 229 처리기가 타이머로 같은 textarea 변화를 다시 전송하지 않도록 한다.
      if (pending || hangul.test(event.key) || ["Process", "Unidentified"].includes(event.key)) {
        event.stopImmediatePropagation();
      }
      return;
    }
    if (!pending || ["Shift", "Alt", "Control", "Meta", "CapsLock"].includes(event.key)) return;
    if (event.key === "Backspace" && !event.ctrlKey && !event.metaKey) {
      // 브라우저가 조합 중 한 글자를 편집하고 다음 input에서 그 결과를 알려 준다.
      event.stopImmediatePropagation();
      return;
    }
    flush();
  }
  capture("keydown", onKey);
  capture("keypress", onKey);
  capture("input", event => {
    if (composing || event.isComposing) return;
    const type = event.inputType;
    if (!["insertText", "insertReplacementText", "deleteContentBackward", "insertLineBreak"].includes(type)) return;
    const value = field.value;
    if (!pending) {
      if (!hangul.test(event.data || "")) return;
      offset = Math.max(0, value.length - event.data.length);
    }
    event.stopImmediatePropagation();
    // "간" 다음에 모음을 누르면 브라우저가 마지막 글자 대신 "가나"를 돌려준다.
    // 이미 확정한 "가" 앞의 문자열은 다시 보내지 않는다.
    const tail = value.slice(offset);
    pending = hangul.test(tail.slice(-1)) ? tail.slice(-1) : "";
    offset = value.length - pending.length;
    const fixed = tail.slice(0, tail.length - pending.length);
    if (fixed) term.input(fixed.replace(/\u00a0/g, " ").replace(/\n/g, "\r"), true);
    paint();
  });
  const render = term.onRender(() => { if (pending) paint(); });
  return {
    clear, flush,
    dispose() {
      events.abort();
      render.dispose();
      preview.remove();
    },
  };
}
