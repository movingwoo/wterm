/* 프로젝트 카드 DOM과 세션 시작/재접속/종료 액션을 담당한다. */
import { agentFor, createConnectionEditor, destination, methodLabel } from "./connection-editor.js";

export function createProjectSidebar({
  root,
  getProjects,
  getCatalog,
  getActiveTab,
  findTab,
  activateTab,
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
  let hadConnections;

  function syncStatus(message = "") {
    sync.hidden = !message;
    sync.textContent = message;
  }

  async function endConnection(row, tab) {
    if (row.method === "sftp") return closeTab(tab);
    const params = new URLSearchParams({ project: row.id, agent: agentFor(row) });
    const response = await fetch("/api/session/end?" + params, { method: "POST" });
    if (response.status === 401) return showLogin();
    if (!response.ok) throw new Error("세션을 종료하지 못했습니다. 다시 시도하세요.");
  }

  function renderConnections() {
    const { connections, servers } = getCatalog();
    const hasConnections = connections.length > 0;
    if (hadConnections !== hasConnections) legacy.open = !hasConnections;
    hadConnections = hasConnections;
    legacy.hidden = !getProjects().length;
    list.replaceChildren();
    if (!hasConnections) {
      const empty = document.createElement("p");
      empty.textContent = "자주 쓰는 연결을 추가해 한 번에 여세요.";
      list.append(empty);
      return;
    }
    const targets = new Map(servers.map(s => [s.id, destination(s)]));
    for (const row of connections) {
      const target = targets.get(row.server_id) || "W-Term";
      const agent = agentFor(row);
      const tab = findTab(row.id, agent);
      const line = document.createElement("div");
      const active = !!tab && tab === getActiveTab();
      line.className = "connection-row" + (active ? " active" : "");
      const open = document.createElement("button");
      open.className = "connection-open";
      open.type = "button";
      open.setAttribute("aria-current", String(active));
      const dot = document.createElement("span");
      const issue = tab?.failed;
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
      if (row.settings_pending) open.title += " · 실행 중인 세션은 변경 전 설정 사용";
      open.append(dot, title, type, detail);
      open.onclick = () => {
        if (tab && (tab.files || tab.ws || tab.statusCls === "connecting")) activateTab(tab);
        else openTab(row.id, agent, "attach");
      };
      const more = document.createElement("button");
      more.type = "button";
      more.className = "connection-more";
      more.textContent = "⋯";
      more.setAttribute("aria-label", row.name + " 더보기");
      more.setAttribute("aria-haspopup", "dialog");
      more.onclick = () => editor.more(row, tab);
      line.append(open, more);
      list.append(line);
    }
  }

  function makeEndButton(project, agent, label, live) {
    if (!live) return null;
    const key = `${project.name}#${agent}`;
    const button = document.createElement("button");
    button.className = "end";
    button.title = endingKeys.has(key)
      ? `${label} 세션을 종료하는 중입니다`
      : `실행 중인 ${label} 세션을 종료합니다`;
    // 진행 중 표시는 "종료"와 같은 폭이어야 한다. 더 긴 글자는 그 순간 카드의
    // grid track을 다시 배분해 이웃 버튼을 두 줄로 접는다.
    const ending = endingKeys.has(key);
    button.textContent = ending ? "…" : "종료";
    button.disabled = ending;
    button.setAttribute("aria-busy", String(ending));
    button.onclick = async () => {
      if (!confirm(`'${project.name}'의 실행 중인 ${label} 세션을 종료할까요?`)) return;
      endingKeys.add(key);
      button.disabled = true;
      button.textContent = "…";
      button.setAttribute("aria-busy", "true");
      try {
        const response = await fetch(
          `/api/session/end?project=${encodeURIComponent(project.name)}` +
          `&agent=${encodeURIComponent(agent)}`,
          { method: "POST" }
        );
        if (response.status === 401) showLogin();
      } catch {
        // 아래 렌더에서 버튼을 복구한다. 실제 상태는 서버 푸시가 갱신한다.
      } finally {
        endingKeys.delete(key);
      }
      render();
    };
    return button;
  }

  function makeAgentRow(project, label, agent, live, hasHistory) {
    const row = document.createElement("div");
    row.className = "agent-row";
    const labelEl = document.createElement("span");
    labelEl.className = `agent-label ${agent}`;
    labelEl.textContent = label;

    const open = findTab(project.name, agent);
    const resumeButton = document.createElement("button");
    resumeButton.className = "primary";
    if (open && open.ws) {
      // 같은 세션을 다시 연결하면 서버가 기존 controller를 4000으로 끊는다.
      resumeButton.textContent = "보기";
      resumeButton.title = "열려 있는 탭으로 이동";
      resumeButton.onclick = () => activateTab(open);
    } else {
      resumeButton.textContent = live ? "재접속" : "이어하기";
      resumeButton.title = live
        ? `실행 중인 ${label} 세션에 재접속`
        : `${label}의 이전 세션 목록에서 선택해 이어하기`;
      resumeButton.disabled = !live && !hasHistory;
      resumeButton.onclick = () => openTab(project.name, agent, "resume");
    }

    const newButton = document.createElement("button");
    newButton.textContent = "새 세션";
    newButton.onclick = () => {
      if (
        live &&
        !confirm(`'${project.name}'의 실행 중인 ${label} 세션을 종료하고 새로 시작할까요?`)
      ) return;
      openTab(project.name, agent, "new");
    };
    row.append(labelEl, resumeButton, newButton);
    const endButton = makeEndButton(project, agent, label, live);
    // has-end가 있는 행만 네 번째 track을 연다. 빈 track은 오른쪽 정렬을 깨뜨린다.
    if (endButton) {
      row.appendChild(endButton);
      row.classList.add("has-end");
    }
    return row;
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
      for (const [live, cls, text] of [
        [project.live, "", "CLAUDE"],
        [project.codex_live, "codex", "CODEX"],
        [project.shell_live, "shell", "SHELL"],
      ]) {
        if (!live) continue;
        const badge = document.createElement("span");
        badge.className = `badge${cls ? ` ${cls}` : ""}`;
        badge.textContent = text;
        nameEl.appendChild(badge);
      }

      const pathEl = document.createElement("div");
      pathEl.className = "path";
      pathEl.textContent = project.ssh ? `${project.ssh}:${project.path}` : project.path;

      const actions = document.createElement("div");
      actions.className = "actions";
      actions.append(
        makeAgentRow(project, "Claude", "claude", project.live, project.has_history),
        makeAgentRow(
          project, "Codex", "codex", project.codex_live, project.codex_has_history
        )
      );

      const openShell = findTab(project.name, "shell");
      const shellButton = document.createElement("button");
      if (openShell && openShell.ws) {
        shellButton.textContent = "셸 보기";
        shellButton.title = "열려 있는 셸 탭으로 이동";
        shellButton.onclick = () => activateTab(openShell);
      } else {
        shellButton.textContent = project.shell_live ? "셸 재접속" : "셸";
        shellButton.title = project.ssh
          ? `원격 셸 열기 (ssh ${project.ssh})`
          : "이 디렉터리에서 로컬 셸 열기";
        shellButton.onclick = () => openTab(project.name, "shell", "attach");
      }

      const shellRow = document.createElement("div");
      shellRow.className = "agent-row shell-row";
      const shellLabel = document.createElement("span");
      shellLabel.className = "agent-label shell";
      shellLabel.textContent = "Shell";
      shellRow.append(shellLabel, shellButton);
      const endShellButton = makeEndButton(
        project, "shell", "셸", project.shell_live
      );
      if (endShellButton) {
        shellRow.appendChild(endShellButton);
        shellRow.classList.add("has-end");
      }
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

  return { render, syncStatus, closeEditor: editor.close };
}
