/* 파일 탭마다 독립된 소켓. 서버가 청크를 처리한 뒤에만 다음 청크를 보낸다. */
import { button, element } from "./sftp-ui.js";
import { createFileList } from "./sftp-list.js";
import { createTransfers } from "./sftp-transfer.js";
import { createSftpPrompts, errors, errorText } from "./sftp-auth.js";

export function createFileBrowser(host, project, showLogin, status, images) {
  const footer = element("div", "", "sftp-footer");
  const note = element("span");
  const retry = button("다시 연결", connect);
  const transfers = createTransfers({ note, run, refresh, errorText });
  const view = createFileList(host, {
    note, navigate, change, preview: images.open,
    upload: files => transfers.enqueue(files, true),
    download: items => transfers.enqueue(items, false),
  });

  const prompts = createSftpPrompts(host, note);
  host.classList.add("sftp");
  note.setAttribute("role", "status");
  retry.hidden = true;
  footer.append(note, view.summary, transfers.progress, transfers.stop, transfers.toggle, retry);
  host.append(view.toolbar, prompts.trust, prompts.login, view.list, transfers.conflict, transfers.panel, footer);

  let socket;
  let pending;
  let disposed = false;
  let busy = true;

  function lock(value) {
    busy = value;
    view.lock(value);
    transfers.lock(value);
    host.setAttribute("aria-busy", String(value));
    host.classList.remove("dropping");
  }

  function request(connection, message) {
    return new Promise((resolve, reject) => {
      if (disposed || connection !== socket || connection.readyState !== WebSocket.OPEN) {
        return reject(new Error("connection"));
      }
      if (pending) return reject(new Error("io"));
      connection.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
      pending = { resolve, reject };
    });
  }

  function render(data, failures) {
    if (view.render(data, failures)) transfers.clear();
    transfers.setChunk(data.chunk);
  }

  function reset() {
    prompts.reset();
    images.disconnect();
    pending?.reject(new Error("connection"));
    pending = null;
    transfers.clear();
    view.clear();
    lock(true);
  }

  function connect() {
    lock(true);
    retry.hidden = true;
    note.textContent = "SFTP에 연결 중…";
    status("connecting", note.textContent);
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(scheme + "://" + location.host + "/api/sftp/ws?project=" +
      encodeURIComponent(project));
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => {
      if (disposed || socket.readyState !== WebSocket.OPEN) return;
      const result = typeof data === "string" ? JSON.parse(data) : data;
      if (pending) {
        const { resolve, reject } = pending;
        pending = null;
        if (result.type === "error") reject(new Error(result.code));
        else resolve(result);
      } else if (result.type === "host-key" || result.type === "password") {
        prompts.handle(socket, result);
      } else if (result.type === "list") {
        images.connect(result.image_source);
        render(result);
        status("connected", "SFTP 연결됨");
        lock(false);
      }
    };
    socket.onclose = (event) => {
      if (disposed) return;
      reset();
      note.textContent = errors[event.reason] || errors.connection;
      status("disconnected", note.textContent);
      retry.hidden = false;
      if (event.code === 4401) showLogin("인증이 만료되었습니다. 다시 로그인하세요.");
    };
  }

  async function run(action) {
    if (busy || disposed || socket.readyState !== WebSocket.OPEN) return;
    // 파일 선택기나 로컬 읽기가 늦게 끝나도 재접속한 소켓에는 요청하지 않는다.
    const connection = socket;
    const active = () => !disposed && socket === connection && connection.readyState === WebSocket.OPEN;
    lock(true);
    try {
      await action(message => request(connection, message));
    } catch (error) {
      if (active()) note.textContent = errorText(error);
    } finally {
      if (active()) lock(false);
    }
  }

  async function refresh(send, failures) {
    render(await send({ type: "list" }), failures);
  }

  function navigate(destination) {
    run(async send => render(await send(destination ? { type: "cd", ...destination } : { type: "list" })));
  }

  function change(commands) {
    run(async send => {
      const failures = new Map();
      for (const command of commands) {
        try {
          await send(command);
        } catch (error) {
          if (error.message === "connection" || error.message === "directory-changed") throw error;
          failures.set(command.name, errorText(error));
        }
      }
      await refresh(send, failures);
      if (failures.size) {
        const [name, reason] = failures.entries().next().value;
        note.textContent = "실패 " + failures.size + "개 · " + name + " · " + reason;
      }
    });
  }

  host.ondragover = event => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy ? "none" : "copy";
    host.classList.toggle("dropping", !busy);
  };
  host.ondragleave = event => {
    if (!host.contains(event.relatedTarget)) host.classList.remove("dropping");
  };
  host.ondrop = event => {
    event.preventDefault();
    host.classList.remove("dropping");
    if (busy) return;
    const files = Array.from(event.dataTransfer.items)
      .filter(item => item.kind === "file" && !item.webkitGetAsEntry?.()?.isDirectory)
      .map(item => item.getAsFile()).filter(Boolean);
    if (files.length) transfers.enqueue(files, true);
    else note.textContent = "일반 파일을 선택하세요.";
  };

  connect();
  return {
    revoke() {
      if (socket.readyState === WebSocket.CLOSED) return;
      reset();
      socket.close();
    },
    dispose() {
      disposed = true;
      reset();
      socket.close();
    },
  };
}
