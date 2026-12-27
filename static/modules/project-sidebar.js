/* 프로젝트 카드 DOM과 세션 시작/재접속/종료 액션을 담당한다. */
import { agentFor, createConnectionEditor, destination, methodLabel } from "./connection-editor.js";
import { createConnectionOrder } from "./connection-order.js";

export function createProjectSidebar({
  root,
  getProjects,
  getCatalog,
  getActiveTab,
  getTabs,
  findTab,
  openTab,
  closeTab,
  showLogin,
}) {
  // 응답 전에 상태 푸시가 와서 목록을 다시 그릴 수 있으므로 DOM 버튼이 아니라
  // 세션 키에 진행 상태를 둔다.
  const endingKeys = new Set();
  const list = root.querySelector("#connection-list");
  const legacy = root.querySelector("#legacy-projects");
  const cards = root.querySelector(".legacy-list");
  const sync = document.getElementById("sync-status");
  const editor = createConnectionEditor({ getCatalog, showLogin, endConnection });
  const order = createConnectionOrder(list, renderConnections, showLogin, syncStatus);
  let hadConnections;

  function syncStatus(message = "") {
    sync.hidden = !message;
    sync.textContent = message;
  }

  async function endConnection(row, sessionId) {
    if (row.method === "sftp") {
      const tab = findTab(row.id, "sftp", sessionId);
      if (tab) closeTab(tab);
      return;
    }
    const params = new URLSearchParams({ project: row.id, agent: agentFor(row) });
    if (sessionId !== undefined) params.set("session", sessionId);
    const response = await fetch("/api/session/end?" + params, { method: "POST" });
    if (response.status === 401) return showLogin();
    if (!response.ok) throw new Error("세션을 종료하지 못했습니다. 다시 시도하세요.");
  }

  function sessionChoices(row, sessions, byId, pending) {
    const choices = document.createElement("div");
    choices.className = "connection-sessions";
    const agent = agentFor(row);
    for (const session of sessions) {
      const tab = byId.get(session.id);
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "세션 #" + session.number;
      button.title = row.name + " " + button.textContent + (tab?.ws || agent === "sftp" ? " 보기" : " 재접속");
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-current", String(tab === getActiveTab()));
      // 상태 목록이 새 셸의 번호보다 먼저 올 수 있다. 그사이 같은 셸을 다시 열지 않는다.
      button.disabled = !tab && pending;
      button.onclick = () => openTab(row.id, agent, session, { existingOnly: true });
      choices.append(button);
    }
    return choices;
  }

  function renderConnections() {
    // 드래그 중에는 포인터를 캡처한 손잡이를 보존하고, 끝나면 최신 목록을 그린다.
    if (order.dragging()) return;
    const focusId = document.activeElement.closest(".connection-grip")?.parentElement.dataset.id;
    const { connections, servers } = getCatalog();
    const hasConnections = connections.length > 0;
    if (hadConnections !== hasConnections) legacy.open = !hasConnections;
    hadConnections = hasConnections;
    legacy.hidden = !getProjects().length;
    list.replaceChildren();
    list.classList.toggle("sortable", connections.length > 1);
    if (!hasConnections) {
      const empty = document.createElement("p");
      empty.textContent = "자주 쓰는 연결을 추가해 한 번에 여세요.";
      list.append(empty);
      return;
    }
    const targets = new Map(servers.map(s => [s.id, destination(s)]));
    const allTabs = getTabs();
    const focused = getActiveTab();
    for (const row of connections) {
      const target = targets.get(row.server_id) || "W-Term";
      const agent = agentFor(row);
      const tabs = allTabs.filter(t => t.name === row.id && t.agent === agent);
      const byId = new Map(tabs.map(t => [t.session.id, t]));
      // 파일 탭은 이 브라우저에서만 고른다. 셸은 다른 기기와 유예 중인 세션도 포함한다.
      const sessions = agent === "sftp"
        ? tabs.map(t => t.session).sort((a, b) => a.number - b.number)
        : row.shells || [];
      const active = tabs.includes(focused);
      const pending = agent === "shell" && tabs.some(t => t.ws && (t.session.id === "new" || t.session.id === 1));
      const connected = t => !t.ended && t.session.id !== "new" && t.statusCls !== "disconnected";
      const preferred = active && connected(focused) ? focused : tabs.find(connected);
      const current = preferred?.session ?? sessions[0];
      const tab = byId.get(current?.id ?? 1);
      const line = document.createElement("div");
      line.className = "connection-row" + (active ? " active" : "");
      if (connections.length > 1) order.addHandle(line, row);
      const open = document.createElement("button");
      open.className = "connection-open";
      open.type = "button";
      open.setAttribute("aria-current", String(active));
      const dot = document.createElement("span");
      const issue = tab?.failed || (!current && tabs.at(-1)?.failed);
      const connecting = tab?.statusCls === "connecting";
      const state = issue ? "접속 실패" : connecting ? "연결 중" : row.live ? "실행 중" : "대기";
      dot.className = "connection-dot" + (issue ? " failed" : connecting ? " connecting" : row.live ? " live" : "");
      dot.setAttribute("aria-label", state);
      dot.setAttribute("role", "img");
      const title = document.createElement("strong");
      title.textContent = row.name;
      const type = document.createElement("span");
      type.className = "connection-type " + row.method;
      type.textContent = methodLabel[row.method];
      const detail = document.createElement("small");
      detail.textContent = (issue ? "접속 실패 · " : "") + target;
      if (row.settings_pending) detail.textContent = "다음 접속 · " + target;
      open.title = [row.name, methodLabel[row.method], target, row.path || "홈", state].join(" · ");
      if (row.settings_pending) open.title += " · 변경 전 설정을 쓰는 세션이 있습니다";
      open.append(dot, title, type, detail);
      open.disabled = !tab && pending;
      open.onclick = () => openTab(row.id, agent, current);
      line.append(open);
      if (row.live || tabs.length) {
        line.classList.add("has-tabs");
        const add = document.createElement("button");
        add.type = "button";
        add.className = "connection-new";
        add.textContent = "＋";
        add.title = row.name + " 새 탭 열기";
        add.setAttribute("aria-label", add.title);
        add.onclick = () => {
          const number = (sessions.at(-1)?.number || 0) + 1;
          openTab(row.id, agent, agent === "sftp" ? { id: number, number } : { id: "new" });
        };
        line.append(add);
      }
      const more = document.createElement("button");
      more.type = "button";
      more.className = "connection-more";
      more.textContent = "⋯";
      more.setAttribute("aria-label", row.name + " 더보기");
      more.setAttribute("aria-haspopup", "dialog");
      more.onclick = () => editor.more(row, sessions);
      line.append(more);
      if (sessions.length > 1 || sessions[0]?.number > 1) {
        line.append(sessionChoices(row, sessions, byId, pending));
      }
      list.append(line);
    }
    if (focusId) list.querySelector(`[data-id="${focusId}"] .connection-grip`)?.focus();
  }

  function makeEndButton(project) {
    const key = project.name;
    const button = document.createElement("button");
    button.className = "end";
    button.title = endingKeys.has(key) ? "셸 세션을 종료하는 중입니다" : "실행 중인 셸 세션을 종료합니다";
    // 진행 중 표시는 "종료"와 같은 폭이어야 한다. 더 긴 글자는 그 순간 카드의
    // grid track을 다시 배분해 이웃 버튼을 두 줄로 접는다.
    const ending = endingKeys.has(key);
    button.textContent = ending ? "…" : "종료";
    button.disabled = ending;
    button.setAttribute("aria-busy", String(ending));
    button.onclick = async () => {
      if (!confirm(`'${project.name}'의 실행 중인 셸 세션을 종료할까요?`)) return;
      endingKeys.add(key);
      button.disabled = true;
      button.textContent = "…";
      button.setAttribute("aria-busy", "true");
      try {
        await endConnection({ id: key, method: "shell" });
      } catch (error) {
        syncStatus(error.message);
      } finally {
        endingKeys.delete(key);
      }
      render();
    };
    return button;
  }

  function render() {
    renderConnections();
    cards.replaceChildren();
    for (const project of getProjects()) {
      const card = document.createElement("div");
      const focused = getActiveTab();
      const active = focused !== null && focused.name === project.name;
      card.className = "project" + (active ? " active" : "");

      const nameEl = document.createElement("div");
      nameEl.className = "name";
      nameEl.textContent = project.name;
      if (project.shell_live) {
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = "실행 중";
        nameEl.appendChild(badge);
      }

      const pathEl = document.createElement("div");
      pathEl.className = "path";
      pathEl.textContent = project.ssh ? `${project.ssh}:${project.path}` : project.path;

      const actions = document.createElement("div");
      actions.className = "actions";
      const shellRow = document.createElement("div");
      shellRow.className = "shell-row";
      const shellButton = document.createElement("button");
      shellButton.type = "button";
      const label = project.ssh ? "SSH" : "로컬 셸";
      const tab = findTab(project.name, "shell");
      const action = tab?.ws ? "보기" : project.shell_live ? "재접속" : "열기";
      shellButton.textContent = label + " " + action;
      shellButton.onclick = () => openTab(project.name, "shell");
      shellRow.append(shellButton);
      if (project.shell_live) shellRow.append(makeEndButton(project));
      actions.append(shellRow);
      if (project.ssh) {
        const files = document.createElement("button");
        files.type = "button";
        files.className = "open-files";
        files.textContent = findTab(project.name, "sftp") ? "SFTP 보기" : "SFTP 파일 열기";
        files.onclick = () => openTab(project.name, "sftp");
        actions.append(files);
      }
      card.append(nameEl, pathEl, actions);
      cards.appendChild(card);
    }
  }

  return { render, syncStatus, closeEditor() { order.cancel(); editor.close(); } };
}
