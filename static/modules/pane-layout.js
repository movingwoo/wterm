/* 분할 관계는 DOM에만 둔다. 그룹 하나는 독립된 비율로 두 창(또는 하위 그룹)을
 * 나눈다. 창을 접을 때는 같은 그룹의 나머지 쪽이 그 자리를 그대로 차지한다. */
export const MAX_PANES = 4;

const storageKey = "wterm.split.ratio";

export function initialRatio(pane) {
  if (pane.el.parentElement.classList.contains("pane-group")) return 0.5;
  try {
    const value = Number(localStorage.getItem(storageKey));
    if (value >= 0.2 && value <= 0.8) return value;
  } catch {
    // 저장소가 막혀 있어도 이번 세션에서 끌어 쓰는 것은 그대로 동작한다.
  }
  return 0.5;
}

function addSplitter(group, horizontal, initial, scheduleFit) {
  const bar = document.createElement("div");
  bar.className = "splitter";
  bar.tabIndex = 0;
  bar.setAttribute("role", "separator");
  bar.setAttribute("aria-orientation", horizontal ? "vertical" : "horizontal");
  bar.setAttribute("aria-label", horizontal ? "창 너비 조절" : "창 높이 조절");
  bar.setAttribute("aria-valuemin", "20");
  bar.setAttribute("aria-valuemax", "80");

  let ratio = initial;
  function setRatio(value) {
    // 0에 가까워지면 fit이 최소 2열로 잘려 PTY가 그 값으로 줄어든다.
    ratio = Math.min(0.8, Math.max(0.2, value));
    group.style.setProperty("--split-ratio", String(ratio));
    bar.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    scheduleFit();
  }
  function save() {
    if (!horizontal || group.parentElement?.classList.contains("pane-group")) return;
    try {
      localStorage.setItem(storageKey, String(ratio));
    } catch {
      /* 저장소가 막혀 있어도 이번 세션 동안은 유지된다 */
    }
  }
  setRatio(ratio);

  bar.addEventListener("pointerdown", down => {
    if (!down.isPrimary || down.button !== 0) return;
    down.preventDefault();
    const { pointerId } = down;
    bar.setPointerCapture(pointerId);
    const events = new AbortController();
    const options = { signal: events.signal };
    function finish() {
      events.abort();
      if (bar.hasPointerCapture(pointerId)) bar.releasePointerCapture(pointerId);
      save();
    }
    bar.addEventListener("pointermove", e => {
      if (e.pointerId !== pointerId) return;
      const box = group.getBoundingClientRect();
      const size = horizontal ? box.width : box.height;
      const offset = horizontal ? e.clientX - box.left : e.clientY - box.top;
      const gap = horizontal ? bar.offsetWidth : bar.offsetHeight;
      if (size > gap) setRatio((offset - gap / 2) / (size - gap));
    }, options);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      bar.addEventListener(type, finish, options);
    }
  });
  bar.addEventListener("keydown", e => {
    const keys = horizontal ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (!keys.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    setRatio(ratio + (e.key === keys[0] ? -0.05 : 0.05));
    save();
  });
  return bar;
}

export function splitPane(pane, added, direction, scheduleFit) {
  const horizontal = direction === "left" || direction === "right";
  const before = direction === "left" || direction === "top";
  const group = document.createElement("div");
  group.className = horizontal ? "pane-group columns" : "pane-group rows";
  // 기존 좌우 분할 값은 최상위 좌우 경계에만 쓴다. 하위 경계는 각각 독립적이다.
  const bar = addSplitter(group, horizontal, horizontal ? initialRatio(pane) : 0.5, scheduleFit);
  pane.el.replaceWith(group);
  if (before) group.append(added.el, bar, pane.el);
  else group.append(pane.el, bar, added.el);
}

export function collapsePane(pane, panes) {
  const group = pane.el.parentElement;
  const sibling = group.firstElementChild === pane.el ? group.lastElementChild : group.firstElementChild;
  group.replaceWith(sibling);
  return panes.find(other => sibling.contains(other.el));
}

// 같은 방향으로 연달아 나눌 때 네 번째 창이 화면의 1/8까지 작아지지 않게
// 각 경계 양쪽에서 필요한 행·열 수를 센다. 실제 픽셀 제한은 CSS에서 적용한다.
export function updatePaneLimits(node) {
  if (node.classList.contains("pane")) return { cols: 1, rows: 1 };
  const first = updatePaneLimits(node.firstElementChild);
  const last = updatePaneLimits(node.lastElementChild);
  const columns = node.classList.contains("columns");
  const axis = columns ? "cols" : "rows";
  node.style.setProperty("--first", first[axis]);
  node.style.setProperty("--last", last[axis]);
  return {
    cols: columns ? first.cols + last.cols : Math.max(first.cols, last.cols),
    rows: columns ? Math.max(first.rows, last.rows) : first.rows + last.rows,
  };
}
