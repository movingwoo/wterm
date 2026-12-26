/* 분할 관계는 DOM에만 둔다. 그룹 하나는 독립된 비율로 두 창(또는 하위 그룹)을
 * 나눈다. 창을 접을 때는 같은 그룹의 나머지 쪽이 그 자리를 그대로 차지한다. */
export const MAX_PANES = 4;

const storageKey = "wterm.split.ratio";
const minRatio = 0.2, maxRatio = 0.8;

export function initialRatio(pane) {
  if (pane.el.parentElement.classList.contains("pane-group")) return 0.5;
  try {
    const value = Number(localStorage.getItem(storageKey));
    if (value >= minRatio && value <= maxRatio) return value;
  } catch {
    // 저장소가 막혀 있어도 이번 세션에서 끌어 쓰는 것은 그대로 동작한다.
  }
  return 0.5;
}

// --split-ratio는 넓은 화면에서의 희망값이다. 중첩된 창의 최소 크기가
// 적용된 뒤 실제 위치와 움직일 수 있는 범위는 조절 막대마다 다르다.
function measure(bar) {
  const group = bar.parentElement;
  const columns = group.classList.contains("columns");
  const box = group.getBoundingClientRect();
  const handle = bar.getBoundingClientRect();
  const gap = columns ? handle.width : handle.height;
  const start = columns ? box.left : box.top;
  const size = (columns ? box.width : box.height) - gap;
  if (size <= 0) return null;
  const style = getComputedStyle(group);
  const number = name => parseFloat(style.getPropertyValue(name));
  const first = number("--first"), last = number("--last");
  const unit = Math.min(number("--minimum") / size, number("--usable-fraction") / (first + last));
  const min = Math.max(minRatio, first * unit);
  const max = Math.min(maxRatio, 1 - last * unit);
  const position = ((columns ? handle.left : handle.top) - start) / size;
  return { min, max, position, size, origin: start + gap / 2 };
}

const percent = ratio => String(Math.round(ratio * 1000) / 10);

export function syncSplitters(root) {
  for (const bar of root.querySelectorAll(".splitter")) {
    const bounds = measure(bar);
    if (!bounds) continue;
    bar.setAttribute("aria-valuemin", percent(bounds.min));
    bar.setAttribute("aria-valuemax", percent(bounds.max));
    bar.setAttribute("aria-valuenow", percent(bounds.position));
  }
}

function addSplitter(group, horizontal, initial, scheduleFit) {
  const bar = document.createElement("div");
  bar.className = "splitter";
  bar.tabIndex = 0;
  bar.setAttribute("role", "separator");
  bar.setAttribute("aria-orientation", horizontal ? "vertical" : "horizontal");
  bar.setAttribute("aria-label", horizontal ? "창 너비 조절" : "창 높이 조절");
  group.style.setProperty("--split-ratio", String(initial));

  function setRatio(value, bounds) {
    // 0에 가까워지면 fit이 최소 2열로 잘려 PTY가 그 값으로 줄어든다.
    const ratio = Math.min(bounds.max, Math.max(bounds.min, value));
    group.style.setProperty("--split-ratio", String(ratio));
    bar.setAttribute("aria-valuenow", percent(ratio));
    scheduleFit();
  }
  function save() {
    if (!horizontal || group.parentElement?.classList.contains("pane-group")) return;
    try {
      localStorage.setItem(storageKey, group.style.getPropertyValue("--split-ratio"));
    } catch {
      /* 저장소가 막혀 있어도 이번 세션 동안은 유지된다 */
    }
  }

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
      const bounds = measure(bar);
      if (!bounds) return;
      const coordinate = horizontal ? e.clientX : e.clientY;
      setRatio((coordinate - bounds.origin) / bounds.size, bounds);
    }, options);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      bar.addEventListener(type, finish, options);
    }
  });
  bar.addEventListener("keydown", e => {
    const keys = horizontal ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (!keys.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const bounds = measure(bar);
    if (!bounds) return;
    setRatio(bounds.position + (e.key === keys[0] ? -0.05 : 0.05), bounds);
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
