/* 파일 탭마다 독립된 소켓. 서버가 청크를 처리한 뒤에만 다음 청크를 보낸다. */
const errors = {
  "host-key": "등록한 서버 지문과 다르거나 검증할 수 없습니다. 연결을 차단했습니다.",
  "host-file": "지문 파일을 읽거나 쓸 수 없습니다. W-Term 서버의 SSH 설정과 known_hosts 권한을 확인하세요.",
  "host-custom": "별도 SSH 설정을 사용 중입니다. 먼저 SSH 터미널에서 서버 지문을 확인하고 등록하세요.",
  cancelled: "서버 지문 확인을 취소했습니다.",
  auth: "SSH 인증에 실패했습니다. 원격 사용자명과 서버가 허용하는 인증 방식을 확인하세요.",
  unsupported: "서버가 SFTP 또는 요청한 파일 작업을 지원하지 않습니다.",
  denied: "파일 또는 폴더에 접근할 권한이 없습니다.",
  missing: "파일 또는 폴더가 없습니다.",
  invalid: "파일 이름이나 전송 크기를 확인하세요.",
  truncated: "전송 도중 원본 파일 크기가 바뀌었습니다.",
  timeout: "응답 시간이 초과되었습니다.",
  "too-many": "폴더에 항목이 너무 많습니다.",
  connection: "SFTP 연결이 끊겼습니다.",
  io: "원격 파일 작업에 실패했습니다.",
};

function element(tag, label = "") {
  const node = document.createElement(tag);
  node.textContent = label;
  return node;
}

function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.onclick = action;
  return node;
}

function sizeLabel(size) {
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KB";
  return (size / (1024 * 1024)).toFixed(1) + " MB";
}

export function createFileBrowser(host, project, showLogin, status) {
  const toolbar = element("div");
  const path = element("div");
  const list = element("div");
  const footer = element("div");
  const note = element("span");
  const picker = element("input");
  picker.type = "file";
  picker.hidden = true;
  const parent = button("상위 폴더", () => navigate(".."));
  const refresh = button("새로고침", () => navigate());
  const upload = button("업로드", () => picker.click());
  const cancel = button("취소", () => {
    cancelled = true;
    cancel.disabled = true;
    note.textContent = "전송 취소 중…";
  });
  const retry = button("다시 연결", connect);
  const progress = element("progress");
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
  progress.setAttribute("aria-label", "파일 전송 진행률");
  host.classList.add("sftp");
  toolbar.className = "sftp-tools";
  path.className = "sftp-path";
  list.className = "sftp-list";
  footer.className = "sftp-footer";
  note.setAttribute("role", "status");
  retry.hidden = cancel.hidden = progress.hidden = true;
  toolbar.append(parent, refresh, upload, picker);
  footer.append(note, progress, cancel, retry);
  host.append(toolbar, path, trust, login, list, footer);

  let socket;
  let pending;
  let chunk;
  let cancelled = false;
  let disposed = false;

  function lock(busy) {
    toolbar.inert = list.inert = busy;
    host.setAttribute("aria-busy", String(busy));
  }

  function request(message) {
    return new Promise((resolve, reject) => {
      if (disposed || socket.readyState !== WebSocket.OPEN) return reject(new Error("connection"));
      pending = { resolve, reject };
      socket.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
    });
  }

  function render(data) {
    chunk = data.chunk;
    path.textContent = data.path;
    parent.disabled = data.path === "/";
    list.replaceChildren();
    const sorted = data.entries.sort((a, b) =>
      Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, "ko")
    );
    for (const item of sorted) {
      const row = element("div");
      const name = item.directory
        ? button(item.name, () => navigate(item.name))
        : element("span", item.name);
      name.dir = "auto";
      row.append(name);
      if (item.directory) {
        row.append(element("small", "폴더"));
      } else {
        const save = button("다운로드", () => run(() => download(item)));
        save.setAttribute("aria-label", item.name + " 다운로드");
        row.append(element("small", sizeLabel(item.size)), save);
      }
      list.append(row);
    }
    note.textContent = sorted.length ? "항목 " + sorted.length + "개" : "빈 폴더입니다.";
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
      trust.hidden = true;
      trust.replaceChildren();
      secret.value = "";
      login.hidden = true;
      pending?.reject(new Error("connection"));
      pending = null;
      if (disposed) return;
      lock(true);
      list.replaceChildren();
      path.textContent = "";
      note.textContent = errors[event.reason] || errors.connection;
      status("disconnected", note.textContent);
      if (event.code === 4401) showLogin("인증이 만료되었습니다. 다시 로그인하세요.");
      else retry.hidden = false;
    };
  }

  async function run(action) {
    lock(true);
    cancelled = false;
    cancel.disabled = false;
    try {
      await action();
    } catch (error) {
      if (socket.readyState !== WebSocket.OPEN || disposed) return;
      if (!progress.hidden) await request({ type: "cancel" }).catch(() => {});
      if (error.name !== "AbortError") note.textContent = errors[error.message] || errors.io;
    } finally {
      progress.hidden = cancel.hidden = true;
      if (socket.readyState === WebSocket.OPEN) lock(false);
    }
  }

  function navigate(name) {
    run(async () => render(await request(name ? { type: "cd", name } : { type: "list" })));
  }

  function startTransfer(name, size) {
    progress.max = size || 1;
    progress.value = 0;
    note.textContent = name + " · " + sizeLabel(size);
    progress.hidden = cancel.hidden = false;
  }

  async function stop() {
    await request({ type: "cancel" });
    note.textContent = "전송을 취소했습니다.";
  }

  picker.onchange = () => {
    const [file] = picker.files;
    picker.value = "";
    if (!file) return;
    run(async () => {
      const command = { type: "put", name: file.name, size: file.size };
      try {
        await request(command);
      } catch (error) {
        if (error.message !== "exists") throw error;
        if (!confirm("‘" + file.name + "’ 파일을 덮어쓸까요?")) return;
        await request({ ...command, overwrite: true });
      }
      startTransfer(file.name, file.size);
      for (let offset = 0; offset < file.size; offset += chunk) {
        const data = await file.slice(offset, offset + chunk).arrayBuffer();
        if (cancelled) return stop();
        await request(data);
        progress.value += data.byteLength;
      }
      if (cancelled) return stop();
      cancel.disabled = true;
      await request({ type: "finish" });
      render(await request({ type: "list" }));
      note.textContent = file.name + " 업로드 완료";
    });
  };

  async function download(item) {
    // 큰 파일은 지원 브라우저에서 선택한 파일로 직접 쓴다.
    const destination = item.size >= 16 * 1024 * 1024 && window.showSaveFilePicker
      ? await window.showSaveFilePicker({ suggestedName: item.name }) : null;
    const parts = [];
    let writer;
    try {
      if (destination) writer = await destination.createWritable();
      const meta = await request({ type: "get", name: item.name });
      startTransfer(item.name, meta.size);
      let received = 0;
      for (;;) {
        if (cancelled) return await stop();
        const data = await request({ type: "next" });
        if (data.type === "done") break;
        if (writer) await writer.write(data);
        else parts.push(data);
        received += data.byteLength;
        progress.value = received;
      }
      if (received !== meta.size) throw new Error("truncated");
      if (cancelled) return await stop();
      if (writer) {
        await writer.close();
        writer = null;
      } else {
        const link = element("a");
        link.download = item.name;
        link.href = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      }
      note.textContent = item.name + " 전송 완료";
    } finally {
      if (writer) await writer.abort().catch(() => {});
    }
  }

  connect();
  return {
    dispose() {
      secret.value = "";
      disposed = true;
      cancelled = true;
      socket.close();
    },
  };
}
