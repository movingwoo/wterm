import { MAX_PANES, initialRatio } from "./pane-layout.js";

const directions = { top: "위", left: "왼쪽", center: "합류", right: "오른쪽", bottom: "아래" };

/* 이동 버튼과 탭 드래그는 같은 버튼을 대상으로 삼는다. 결정하기 전까지는
 * 미리보기만 바꾼다. PTY 크기, 탭 소속과 소켓은 그대로 둔다. */
export function createPaneDock({ root, panes, enabled, place }) {
  let pending = null;
  let showing = false;

  function cancel() {
    pending?.abort();
    pending = null;
    showing = false;
  }

  function show(source, tab, dragging) {
    const choices = new Map();
    const overlays = [];
    let selected;
    const options = { signal: pending.signal };
    const capture = { ...options, capture: true };

    function preview(button) {
      if (button === selected) return;
      if (selected) {
        selected.classList.remove("selected");
        delete choices.get(selected).overlay.dataset.preview;
      }
      selected = choices.has(button) ? button : null;
      if (selected) {
        selected.classList.add("selected");
        choices.get(selected).overlay.dataset.preview = selected.dataset.direction;
      }
    }

    function commit(button) {
      const target = choices.get(button);
      cancel();
      if (target) place(target.pane, button.dataset.direction, tab);
    }

    for (const [index, pane] of panes.entries()) {
      if (!tab && pane !== source) continue;
      const join = tab && pane !== source;
      // 자기 창의 유일한 탭을 나누면 도로 빈 창이 접혀 제자리로 돌아온다.
      const split = panes.length < MAX_PANES && (!tab || join || source.tabs.length > 1);
      if (!join && !split) continue;
      const overlay = document.createElement("div");
      overlay.className = "pane-guide";
      overlay.style.setProperty("--split-ratio", initialRatio(pane));
      const pad = document.createElement("div");
      pad.className = "dock-pad";
      pad.setAttribute("role", "group");
      const name = pane.activeTab?.nameEl.textContent || "빈 창";
      pad.setAttribute("aria-label", `${index + 1}번 창 · ${name} · ${tab ? "탭 이동" : "빈 창 분할"}`);
      for (const [direction, label] of Object.entries(directions)) {
        if (direction === "center" ? !join : !split) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.direction = direction;
        button.textContent = label;
        button.setAttribute("aria-label", direction === "center" ? "이 창에 합류" : label + " 분할");
        button.addEventListener("focus", () => preview(button));
        button.addEventListener("click", () => commit(button));
        pad.append(button);
        choices.set(button, { pane, overlay });
      }
      overlay.append(pad);
      pane.el.append(overlay);
      overlays.push(overlay);
    }

    if (!choices.size) return cancel();
    showing = true;
    const trigger = tab ? tab.moveEl : source.splitEl;
    trigger.setAttribute("aria-expanded", "true");
    tab?.el.classList.add("moving");
    pending.signal.addEventListener("abort", () => {
      for (const overlay of overlays) overlay.remove();
      trigger.setAttribute("aria-expanded", "false");
      tab?.el.classList.remove("moving");
    });

    const buttons = [...choices.keys()];
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
        if (!dragging) trigger.focus();
      } else if (e.key === "Tab" && !dragging) {
        e.preventDefault();
        const index = buttons.indexOf(document.activeElement);
        buttons[(index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
      }
    }, capture);
    window.addEventListener("pointerdown", e => {
      if (choices.has(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // 바깥을 누른 손을 뗄 때 바로 아래의 탭 닫기나 연결 버튼까지 누르지 않는다.
      root.setPointerCapture(e.pointerId);
      cancel();
    }, capture);
    if (dragging) {
      // 포인터를 잡은 동안 event.target은 항상 root다. 실제 놓는 지점은
      // 매번 좌표로 찾는다. 마지막 move 뒤에 취소하거나 영역 밖에 놓을 수도 있다.
      const hit = e => document.elementFromPoint(e.clientX, e.clientY);
      root.setPointerCapture(dragging.pointerId);
      root.addEventListener("lostpointercapture", cancel, options);
      preview(hit(dragging));
      root.addEventListener("pointermove", e => preview(hit(e)), options);
      root.addEventListener("pointerup", e => {
        if (e.pointerId === dragging.pointerId) commit(hit(e));
      }, options);
    } else {
      // 버튼 모드의 미리보기와 Enter 대상은 항상 같은 버튼이다.
      window.addEventListener("pointermove", e => {
        if (choices.has(e.target)) e.target.focus({ preventScroll: true });
      }, options);
      buttons[0].focus({ preventScroll: true });
    }
  }

  function begin() {
    cancel();
    pending = new AbortController();
    const options = { signal: pending.signal };
    window.addEventListener("blur", cancel, options);
    window.addEventListener("pointercancel", cancel, options);
    return options;
  }

  function open(pane, tab = null) {
    if (!enabled()) return;
    begin();
    show(pane, tab, null);
  }

  function bindTab(tab) {
    tab.moveEl.addEventListener("click", () => open(tab.pane, tab));
    tab.el.addEventListener("pointerdown", down => {
      if (!enabled() || down.pointerType === "touch" || down.button !== 0 ||
          !down.isPrimary || down.target.closest("button") || tab.moveEl.hidden) return;
      const options = begin();
      // 짧은 클릭과 더블클릭은 탭 선택과 최대화에 남긴다.
      window.addEventListener("pointermove", e => {
        if (showing || e.pointerId !== down.pointerId) return;
        if (!(e.buttons & 1)) return cancel();
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return;
        show(tab.pane, tab, e);
      }, options);
      window.addEventListener("pointerup", cancel, options);
    });
  }

  return { bindTab, open, cancel, get showing() { return showing; } };
}
