/* 저장한 연결의 편집과 공유 서버 관리. 서버/연결을 함께 추가할 때도 POST 한 번으로 저장한다. */
export const methodLabel = {
  ssh: "SSH", sftp: "SFTP", claude: "Claude", codex: "Codex", shell: "로컬 셸",
};

export const agentFor = row => row.method === "ssh" ? "shell" : row.method;

export function destination(server) {
  if (!server) return "W-Term";
  const user = server.user ? server.user + "@" : "";
  const host = server.host.includes(":") ? "[" + server.host + "]" : server.host;
  return user + host + (server.port ? ":" + server.port : "");
}

function button(text, action, cls = "") {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = text;
  node.className = cls;
  node.onclick = action;
  return node;
}

function visible(field, show) {
  field.hidden = field.disabled = !show;
}

export function createConnectionEditor({ getCatalog, showLogin, endConnection }) {
  const dialog = document.getElementById("connection-editor");
  const form = dialog.querySelector("form");
  const fields = form.elements;
  const heading = dialog.querySelector("h2");
  const actions = dialog.querySelector("#editor-actions");
  const connection = dialog.querySelector("#connection-fields");
  const server = dialog.querySelector("#server-fields");
  const launch = dialog.querySelector("#start-fields");
  const error = dialog.querySelector("#editor-error");
  const hint = dialog.querySelector("#editor-hint");
  const footer = dialog.querySelector("footer");
  let mode, editing, saving = false;

  function note(text = "") {
    hint.textContent = text;
    hint.hidden = !text;
  }

  function close() {
    dialog.close();
    form.reset();
    fields.server.replaceChildren();
    editing = null;
    heading.textContent = "";
    actions.replaceChildren();
  }

  function view(title, next, source) {
    mode = next;
    editing = source;
    heading.textContent = title;
    form.reset();
    error.hidden = true;
    note();
    actions.replaceChildren();
    actions.hidden = next !== "actions" && next !== "servers";
    visible(connection, next === "connection");
    visible(launch, next === "connection");
    visible(server, next === "server");
    footer.hidden = !actions.hidden;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }

  function update(changed = "") {
    const method = fields.method.value;
    const ai = method === "claude" || method === "codex";
    const local = method === "shell";
    const picker = fields.server;
    const servers = getCatalog().servers;
    if (mode === "connection") {
      const previous = picker.value;
      picker.replaceChildren();
      if (ai || local) picker.add(new Option("로컬 · W-Term 서버", ""));
      for (const item of servers) {
        picker.add(new Option(item.name + " · " + destination(item), item.id));
      }
      picker.add(new Option("＋ 새 서버 등록", "new"));
      if (local || (ai && changed === "method" && previous === "new" && !fields.host.value && !fields.serverName.value)) {
        picker.value = "";
      } else if ([...picker.options].some(o => o.value === previous)) picker.value = previous;
      visible(picker.parentElement, !local);
      visible(server, !local && picker.value === "new");
      fields.label.required = local || picker.value === "";
      visible(fields.start.parentElement, ai);
      const remote = servers.find(s => s.id === picker.value);
      const password = (server.hidden ? remote?.auth : fields.auth.value) === "password";
      fields.start.disabled = ai && password;
      if (fields.start.disabled) fields.start.value = "attach";
      if (ai && password) {
        note("비밀번호 인증에서는 원격 대화 기록을 미리 조회할 수 없어 새 세션으로 시작합니다.");
      } else if (ai && picker.value && fields.start.value !== "attach") {
        note("원격 대화를 이어가려면 먼저 SSH로 서버 지문을 승인하고 키로 로그인할 수 있어야 합니다.");
      } else {
        note(editing?.live ? "현재 세션은 유지됩니다. 변경한 설정은 다음 새 접속부터 적용됩니다." : "");
      }
    }
    visible(fields.identity.parentElement, fields.auth.value === "key");
    dialog.querySelector("#auto-auth-hint").hidden = fields.auth.value !== "auto";
    suggestNames();
  }

  function suggestNames() {
    if (!server.hidden) {
      fields.serverName.placeholder = fields.host.value.trim()
        ? serverData().name : "비우면 접속 주소 사용";
    }
    if (mode === "connection") {
      fields.label.placeholder = fields.label.required ? "예) 개발 터미널" : connectionName();
    }
  }

  function connectionName() {
    const selected = getCatalog().servers.find(item => item.id === fields.server.value);
    const name = selected?.name || serverData().name || "서버 이름";
    return name.slice(0, 70) + " " + methodLabel[fields.method.value];
  }

  function edit(row, duplicate = false) {
    view(duplicate ? "연결 복제" : row ? "연결 편집" : "연결 추가",
      "connection", duplicate ? null : row);
    fields.method.value = row?.method || "ssh";
    form.querySelector(".method-picker").disabled = !!editing?.live;
    fields.label.value = row ? row.name + (duplicate ? " 복사본" : "") : "";
    fields.path.value = row?.path || "";
    fields.start.value = ["claude", "codex"].includes(row?.method) ? row.start : "continue";
    fields.server.replaceChildren();
    update();
    if (row?.server_id) fields.server.value = row.server_id;
    update();
    fields.label.focus();
    if (duplicate) fields.label.select();
  }

  function editServer(item) {
    view(item ? "서버 편집" : "서버 추가", "server", item);
    if (item) {
      fields.serverName.value = item.name;
      for (const key of ["host", "port", "user", "auth", "identity"]) {
        fields[key].value = item[key] ?? "";
      }
      note("이 서버를 사용하는 모든 연결에 적용됩니다. 실행 중인 세션은 유지됩니다.");
    }
    update();
    fields.serverName.focus();
  }

  function serverData() {
    const data = {
      name: fields.serverName.value.trim(), host: fields.host.value.trim(), user: fields.user.value.trim(),
      port: fields.port.value ? fields.port.valueAsNumber : null,
      auth: fields.auth.value, identity: fields.auth.value === "key" ? fields.identity.value : "",
    };
    if (!data.name && data.host) data.name = destination(data).slice(0, 80);
    return data;
  }

  function connectionData() {
    const method = fields.method.value;
    const row = { name: fields.label.value.trim(), method, path: fields.path.value };
    if (!row.name && !fields.label.required) row.name = connectionName();
    if (["claude", "codex"].includes(method)) {
      row.start = fields.start.disabled ? "attach" : fields.start.value;
    }
    if (method !== "shell") {
      if (fields.server.value === "new") row.server = serverData();
      else row.server_id = fields.server.value || null;
    }
    return row;
  }

  async function perform(operation) {
    if (saving) return;
    saving = true;
    form.inert = true;
    error.hidden = true;
    try {
      await operation();
      close();
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
      error.scrollIntoView({ block: "nearest" });
    } finally {
      saving = false;
      form.inert = false;
    }
  }

  async function save(table, id, body) {
    const path = "/api/" + table + (id ? "/" + encodeURIComponent(id) : "");
    const result = await fetch(path, {
      method: !body ? "DELETE" : id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => { throw new Error("서버에 닿지 않습니다. 연결 상태를 확인하세요."); });
    if (result.status === 401) return showLogin("인증이 만료되었습니다. 다시 로그인하세요.");
    if (!result.ok) {
      const data = await result.json().catch(() => ({}));
      throw new Error(data.error || "저장에 실패했습니다.");
    }
  }

  function remove(table, item) {
    if (confirm("‘" + item.name + "’ 항목을 삭제할까요?")) {
      perform(() => save(table, item.id));
    }
  }

  function manage() {
    view("서버 관리", "servers");
    const { servers, connections } = getCatalog();
    if (!servers.length) note("등록한 서버가 없습니다.");
    for (const item of servers) {
      const line = document.createElement("div");
      const text = document.createElement("div");
      const details = document.createElement("small");
      const count = connections.filter(row => row.server_id === item.id).length;
      line.className = "server-line";
      text.textContent = item.name;
      const auth = { auto: "자동", key: "SSH 키만", password: "비밀번호" };
      details.textContent = destination(item) + " · " + auth[item.auth] + " · 연결 " + count + "개";
      text.append(details);
      line.append(text, button("편집", () => editServer(item)),
        button("삭제", () => remove("servers", item), "danger"));
      actions.append(line);
    }
    actions.append(button("서버 추가", () => editServer(), "primary"));
  }

  function more(row, tab) {
    view(row.name, "actions", row);
    const file = row.method === "sftp";
    actions.append(button("편집", () => edit(row)), button("복제", () => edit(row, true)));
    const end = button("세션 종료", () => {
      if (confirm("‘" + row.name + "’ 세션을 종료할까요?")) {
        perform(() => endConnection(row, tab));
      }
    });
    end.disabled = file ? !tab : !row.live;
    const del = button("삭제", () => remove("connections", row), "danger");
    del.disabled = row.live;
    actions.append(end, del);
    if (row.live) note(file && !tab
      ? "다른 기기의 파일 탭을 닫은 뒤 삭제할 수 있습니다."
      : "세션을 종료한 뒤 삭제할 수 있습니다.");
    actions.querySelector("button").focus();
  }

  dialog.querySelector(".dismiss").onclick = dialog.querySelector(".cancel").onclick = close;
  dialog.oncancel = event => {
    event.preventDefault();
    if (!saving) close();
  };
  form.onchange = event => {
    if (["method", "server", "auth", "start"].includes(event.target.name)) update(event.target.name);
  };
  form.oninput = event => {
    if (["host", "user", "port", "serverName"].includes(event.target.name)) suggestNames();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (mode === "server") perform(() => save("servers", editing?.id, serverData()));
    if (mode === "connection") perform(() => save("connections", editing?.id, connectionData()));
  };
  document.getElementById("add-connection").onclick = () => edit();
  document.getElementById("manage-servers").onclick = manage;
  return { more, close };
}
