/* 파일 탭마다 독립된 소켓. 서버가 청크를 처리한 뒤에만 다음 청크를 보낸다. */
import { button, element } from "./sftp-ui.js";
import { createFileList } from "./sftp-list.js";
import { createTransfers } from "./sftp-transfer.js";

const errors = {
  "host-key": "등록한 서버 지문과 다르거나 검증할 수 없습니다. 연결을 차단했습니다.",
  "host-file": "지문 파일을 읽거나 쓸 수 없습니다. W-Term 서버의 SSH 설정과 known_hosts 권한을 확인하세요.",
  "host-custom": "별도 SSH 설정을 사용 중입니다. 먼저 SSH 터미널에서 서버 지문을 확인하고 등록하세요.",
  cancelled: "서버 지문 확인을 취소했습니다.",
  auth: "SSH 인증에 실패했습니다. 원격 사용자명과 서버가 허용하는 인증 방식을 확인하세요.",
  unsupported: "서버가 SFTP 또는 요청한 파일 작업을 지원하지 않습니다.",
  denied: "파일 또는 폴더에 접근할 권한이 없습니다.",
  missing: "파일 또는 폴더가 없습니다.",
  exists: "같은 이름의 파일이나 폴더가 있습니다.",
  "not-file": "같은 이름의 폴더 또는 일반 파일이 아닌 항목이 있습니다.",
  rmdir: "폴더가 비어 있는지와 삭제 권한을 확인하세요.",
  invalid: "파일 이름이나 전송 크기를 확인하세요.",
  "invalid-path": "이동할 원격 폴더 경로를 확인하세요.",
  "directory-changed": "원격 폴더 경로가 바뀌어 작업을 중단했습니다. 목록을 다시 확인하세요.",
  truncated: "전송 도중 원본 파일 크기가 바뀌었습니다.",
  timeout: "응답 시간이 초과되었습니다.",
  "too-many": "폴더에 항목이 너무 많습니다.",
  connection: "SFTP 연결이 끊겼습니다.",
  io: "원격 파일 작업에 실패했습니다.",
};

function errorText(error) {
  return errors[error.message] || errors.io;
}

export function createFileBrowser(host, project, showLogin, status) {
  const footer = element("div", "", "sftp-footer");
  const note = element("span");
  const retry = button("다시 연결", connect);
  const transfers = createTransfers({ note, run, refresh, errorText });
  const view = createFileList(host, {
    note, navigate, change,
    upload: files => transfers.enqueue(files, true),
    download: items => transfers.enqueue(items, false),
  });

  const trust = element("section");
  trust.className = "sftp-trust";
  trust.hidden = true;
  function confirmHost(result) {
    const respond = accept => {
      if (trust.hidden || socket.readyState !== WebSocket.OPEN) return;
      trust.hidden = true;
      socket.send(JSON.stringify(accept
        ? { type: "trust-host", fingerprint: result.fingerprint }
        : { type: "cancel" }));
      note.textContent = accept ? "서버 지문 확인 중…" : "접속 취소 중…";
    };
    const buttons = element("div");
    buttons.append(button("취소", () => respond(false)), button("승인하고 저장", () => respond(true)));
    trust.replaceChildren(
      element("strong", "처음 접속하는 서버입니다"),
      element("p", result.host + " · 포트 " + result.port + " · " + result.algorithm),
      element("code", result.fingerprint),
      element("p", "서버 관리자가 알려 준 지문과 일치하는지 확인하세요. 승인하면 W-Term 서버의 known_hosts에 저장합니다."),
      buttons,
    );
    trust.hidden = false;
    note.textContent = "서버 지문 확인 대기 중";
  }
  const login = element("form");
  const secret = element("input");
  secret.type = "password";
  secret.placeholder = "SSH 비밀번호";
  secret.setAttribute("aria-label", "SSH 비밀번호");
  secret.autocomplete = "off";
  secret.required = true;
  secret.maxLength = 4096;
  login.className = "sftp-login";
  login.hidden = true;
  login.append(secret, element("button", "접속"));
  login.onsubmit = (event) => {
    event.preventDefault();
    if (login.hidden || socket.readyState !== WebSocket.OPEN) return;
    socket.send(secret.value);
    secret.value = "";
    login.hidden = true;
    note.textContent = "인증 중…";
  };
  host.classList.add("sftp");
  note.setAttribute("role", "status");
  retry.hidden = true;
  footer.append(note, view.summary, transfers.progress, transfers.stop, transfers.toggle, retry);
  host.append(view.toolbar, trust, login, view.list, transfers.conflict, transfers.panel, footer);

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
    trust.hidden = login.hidden = true;
    trust.replaceChildren();
    secret.value = "";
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
      } else if (result.type === "host-key") {
        confirmHost(result);
      } else if (result.type === "password") {
        note.textContent = "접속할 서버의 비밀번호를 입력하세요. 저장하지 않습니다.";
        login.hidden = false;
        if (host.classList.contains("active")) secret.focus();
      } else if (result.type === "list") {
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
