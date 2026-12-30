import { button, element, sizeLabel } from "./sftp-ui.js";
import { createSftpPrompts, errors } from "./sftp-auth.js";

const messages = {
  ...errors,
  "invalid-path": "올바른 절대 경로가 아닙니다.",
  "not-file": "일반 이미지 파일만 열 수 있습니다.",
  format: "지원하지 않거나 손상된 이미지입니다.",
  large: "20 MB 또는 2,400만 픽셀을 넘는 이미지는 열 수 없습니다.",
  outside: "시작 폴더 밖의 파일이나 심볼릭 링크는 열 수 없습니다.",
  source: "원래 연결이 종료되었습니다. 연결을 다시 연 뒤 이미지를 선택하세요.",
  busy: "같은 연결에서 다른 이미지를 여는 중입니다. 잠시 후 다시 시도하세요.",
  connection: "이미지 연결이 끊겼습니다.",
  unsupported: "이 서버에서는 SFTP로 이미지를 읽을 수 없습니다.",
};

function installZoom(stage, canvas, controls) {
  let fit = true;
  let zoom = 1;
  const points = new Map();

  function resize(value, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
    const box = canvas.getBoundingClientRect();
    const view = stage.getBoundingClientRect();
    const left = (x + view.left - box.left) / zoom;
    const top = (y + view.top - box.top) / zoom;
    const scale = Math.min(1, Math.max(1, stage.clientWidth - 48) / canvas.width,
      Math.max(1, stage.clientHeight - 32) / canvas.height);
    fit = value === null;
    zoom = fit ? scale : Math.max(Math.min(scale, 0.1), Math.min(16, value));
    canvas.style.width = Math.max(1, canvas.width * zoom) + "px";
    canvas.style.height = Math.max(1, canvas.height * zoom) + "px";
    stage.scrollLeft = fit ? 0 : left * zoom - x;
    stage.scrollTop = fit ? 0 : top * zoom - y;
    actual.textContent = Math.max(1, Math.round(zoom * 100)) + "%";
    match.setAttribute("aria-pressed", String(fit));
  }

  const smaller = button("−", () => resize(zoom / 1.25));
  const actual = button("100%", () => resize(1), "image-scale");
  const larger = button("+", () => resize(zoom * 1.25));
  const match = button("화면 맞춤", () => resize(null));
  for (const [node, label] of [[smaller, "축소"], [actual, "원본 크기"], [larger, "확대"]]) {
    node.title = label;
    node.setAttribute("aria-label", label);
  }
  controls.append(smaller, actual, larger, match);

  stage.onwheel = event => {
    if (event.deltaY === 0) return;
    event.preventDefault();
    const box = stage.getBoundingClientRect();
    resize(zoom * (event.deltaY > 0 ? 0.85 : 1 / 0.85), event.clientX - box.left, event.clientY - box.top);
  };
  stage.onpointerdown = event => {
    if (event.button !== 0 || points.size >= 2) return;
    stage.setPointerCapture(event.pointerId);
    points.set(event.pointerId, event);
    stage.classList.add("dragging");
  };
  const distance = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  stage.onpointermove = event => {
    const last = points.get(event.pointerId);
    if (!last) return;
    points.set(event.pointerId, event);
    const other = [...points.values()].find(p => p !== event);
    if (other) {
      const box = stage.getBoundingClientRect();
      resize(zoom * distance(event, other) / Math.max(1, distance(last, other)),
        (last.clientX + other.clientX) / 2 - box.left, (last.clientY + other.clientY) / 2 - box.top);
    }
    stage.scrollLeft += (last.clientX - event.clientX) / points.size;
    stage.scrollTop += (last.clientY - event.clientY) / points.size;
  };
  stage.onlostpointercapture = event => {
    points.delete(event.pointerId);
    if (!points.size) stage.classList.remove("dragging");
  };

  const observer = new ResizeObserver(() => {
    if (fit && !stage.hidden && stage.clientWidth > 32 && stage.clientHeight > 32) resize(null);
  });
  observer.observe(stage);
  return { reset: () => resize(null), dispose: () => observer.disconnect() };
}

export function createImageViewer(host, channel, path, status) {
  const name = path.split("/").pop();
  const bar = element("div", "", "image-bar");
  const info = element("span", "", "image-info");
  const title = element("strong", name);
  title.title = path;
  const metrics = element("span");
  info.append(title, metrics);
  const controls = element("div", "", "image-controls");
  const stage = element("div", "", "image-stage");
  const canvas = element("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", name);
  stage.append(canvas);
  const zoom = installZoom(stage, canvas, controls);
  const refresh = button("새로고침", load);
  const save = button("다운로드", download);
  const note = element("p", "", "image-note");
  note.setAttribute("role", "status");
  const prompts = createSftpPrompts(host, note);
  bar.append(info, controls, refresh, save);
  host.classList.add("image-viewer");
  host.tabIndex = -1;
  host.append(bar, prompts.trust, prompts.login, note, stage);

  let file;
  const life = new AbortController();

  function download() {
    if (!file) return;
    const link = element("a");
    link.href = URL.createObjectURL(file);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function load() {
    if (refresh.disabled || life.signal.aborted) return;
    refresh.disabled = save.disabled = stage.hidden = controls.hidden = true;
    note.hidden = false;
    note.textContent = "이미지를 여는 중…";
    status("connecting", note.textContent);
    let bitmap;
    try {
      const data = await channel.read(path, prompts, life.signal);
      if (life.signal.aborted) return;
      const ext = name.split(".").pop().toLowerCase();
      const blob = new Blob([data], { type: "image/" + (ext === "jpg" ? "jpeg" : ext) });
      bitmap = await createImageBitmap(blob);
      if (life.signal.aborted) return;
      if (bitmap.width * bitmap.height > 24_000_000) throw new Error("large");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      file = blob;
      metrics.textContent = bitmap.width + " × " + bitmap.height + " · " + sizeLabel(blob.size);
      save.disabled = stage.hidden = controls.hidden = false;
      note.hidden = true;
      zoom.reset();
      status("connected", name + " · " + metrics.textContent);
    } catch (error) {
      if (life.signal.aborted) return;
      note.textContent = messages[error.message] || messages.format;
      if (file) {
        save.disabled = stage.hidden = controls.hidden = false;
        note.textContent += " 이전에 읽은 이미지를 표시합니다.";
      }
      status("disconnected", note.textContent);
    } finally {
      bitmap?.close();
      refresh.disabled = false;
    }
  }

  return {
    channel, path, load,
    dispose() {
      life.abort();
      prompts.reset();
      zoom.dispose();
      canvas.width = 0;
      file = null;
    },
  };
}
