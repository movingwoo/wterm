// OSC 8의 실제 대상만 사용한다. 화면의 파일명이나 URI의 호스트로 접속 대상을
// 고르지 않는다. 호스트와 시작 폴더는 서버가 원래 소켓의 설정으로 결정한다.
export const imageName = name => /\.(?:png|jpe?g|gif|webp)$/i.test(name);

export function imagePathAt(term, point) {
  const screen = term.element.querySelector(".xterm-screen");
  const box = screen.getBoundingClientRect();
  const x = Math.floor((point.clientX - box.left) * term.cols / box.width);
  const y = Math.floor((point.clientY - box.top) * term.rows / box.height);
  if (!(x >= 0 && x < term.cols && y >= 0 && y < term.rows)) return null;
  const buffer = term.buffer.active;
  const line = buffer.getLine(buffer.viewportY + y);
  const cell = line?.getCell(x);

  // xterm 6.0의 공개 linkHandler는 터치 시 hover가 없고, 활성화 시점에는
  // 마우스 입력이 이미 PTY에 전달된다. 셀 조회를 이곳에 격리하고, 내부 API가
  // 달라지면 일반 클릭으로 돌린다. 기존 HTTP 링크 처리도 그대로 둔다.
  const lead = cell?.getWidth() === 0 && x ? line.getCell(x - 1) : cell;
  const id = lead?.extended?.urlId;
  const uri = id && term._core?._oscLinkService?.getLinkData?.(id)?.uri;
  if (!uri) return null;
  const match = /^file:\/\/[^/?#@]*(\/[^?#]+)$/i.exec(uri);
  if (!match) return null;
  try {
    const path = decodeURIComponent(match[1]);
    return imageName(path) && !/[\x00-\x1f\x7f]/.test(path) ? path : null;
  } catch {
    return null;
  }
}

// 한 손가락으로 같은 링크를 짧게 탭한 경우에만 합성 마우스 이벤트를 막는다.
export function installImageTap(term, open, signal) {
  const root = term.element;
  const capture = { capture: true, signal };
  let tap;
  root.addEventListener("touchstart", event => {
    tap = null;
    if (!event.isTrusted || event.touches.length !== 1 || !event.target.closest(".xterm-screen")) return;
    const point = event.touches[0];
    const path = imagePathAt(term, point);
    if (path) tap = { path, x: point.clientX, y: point.clientY, time: event.timeStamp };
  }, capture);
  root.addEventListener("touchmove", event => {
    const point = event.touches[0];
    if (tap && (event.touches.length !== 1 || Math.hypot(point.clientX - tap.x, point.clientY - tap.y) > 8)) {
      tap = null;
    }
  }, capture);
  root.addEventListener("touchcancel", () => { tap = null; }, capture);
  root.addEventListener("touchend", event => {
    const start = tap;
    tap = null;
    if (!event.isTrusted || !start || event.touches.length || event.timeStamp - start.time > 500 ||
        imagePathAt(term, event.changedTouches[0]) !== start.path) return;
    event.preventDefault();
    open(start.path);
  }, { ...capture, passive: false });
}
