/* 한 항목만 이동한다. 저장된 목록은 다른 브라우저와 같은 상태 푸시로 갱신한다. */
export function createConnectionOrder(list, render, showLogin, syncStatus) {
  const sidebar = list.closest("#sidebar");
  let drag;

  async function move(id, before) {
    try {
      const response = await fetch("/api/connections/" + id + "/order", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ before }),
      });
      if (response.status === 401) return showLogin();
      if (!response.ok) throw new Error();
    } catch {
      syncStatus("순서를 저장하지 못했습니다. 목록을 확인하고 다시 시도하세요.");
    }
  }

  function mark() {
    const { row, y } = drag;
    const others = [...list.children].filter(item => item !== row);
    const before = others.find(item => {
      const box = item.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    const target = before || others.at(-1);
    drag.marker?.classList.remove("drop-before", "drop-after");
    target.classList.add(before ? "drop-before" : "drop-after");
    drag.marker = target;
    drag.before = before?.dataset.id ?? null;
  }

  function scroll() {
    const { top, bottom } = sidebar.getBoundingClientRect();
    const delta = drag.y < top + 36 ? -8 : drag.y > bottom - 36 ? 8 : 0;
    const previous = sidebar.scrollTop;
    sidebar.scrollTop += delta;
    drag.frame = null;
    if (sidebar.scrollTop !== previous) {
      mark();
      drag.frame = requestAnimationFrame(scroll);
    }
  }

  function finish(save) {
    if (!drag) return;
    const { row, before, frame, events, pointerId, handle } = drag;
    drag = null;
    events.abort();
    cancelAnimationFrame(frame);
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    if (save && before !== undefined && before !== (row.nextElementSibling?.dataset.id ?? null)) {
      move(row.dataset.id, before);
    }
    render();
  }

  function start(event) {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    const handle = event.currentTarget;
    const { pointerId, clientY } = event;
    const row = handle.parentElement;
    const events = new AbortController();
    const options = { signal: events.signal };
    handle.setPointerCapture(pointerId);
    drag = { events, handle, row, pointerId, y: clientY };
    handle.addEventListener("pointermove", e => {
      if (e.pointerId !== pointerId) return;
      if (!drag.marker && Math.abs(e.clientY - clientY) < 4) return;
      row.classList.add("dragging");
      drag.y = e.clientY;
      mark();
      if (!drag.frame) drag.frame = requestAnimationFrame(scroll);
    }, options);
    handle.addEventListener("pointerup", e => {
      if (e.pointerId === pointerId) finish(true);
    }, options);
    handle.addEventListener("lostpointercapture", () => finish(false), options);
    handle.addEventListener("pointercancel", () => finish(false), options);
    window.addEventListener("blur", () => finish(false), options);
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") finish(false);
    }, options);
  }

  function addHandle(line, row) {
    line.dataset.id = row.id;
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "connection-grip";
    handle.setAttribute("aria-label", row.name + " 순서 변경");
    handle.title = "드래그하거나 위아래 방향키로 이동";
    handle.onpointerdown = start;
    handle.onkeydown = event => {
      if (drag || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "ArrowUp" && line.previousElementSibling) {
        move(row.id, line.previousElementSibling.dataset.id);
      } else if (event.key === "ArrowDown" && line.nextElementSibling) {
        move(row.id, line.nextElementSibling.nextElementSibling?.dataset.id ?? null);
      }
    };
    line.append(handle);
  }

  return { addHandle, dragging: () => !!drag, cancel: () => finish(false) };
}
