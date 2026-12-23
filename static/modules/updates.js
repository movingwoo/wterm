/* 버전과 사용 중인 세션 수는 로그인 뒤에만 조회한다. 설치는 서버 밖에서 실행한다. */
export function createUpdates(button, dialog, showLogin) {
  const status = dialog.querySelector("[role=status]");
  const sessions = dialog.querySelector(".update-sessions");
  const check = dialog.querySelector(".check");
  const automatic = dialog.querySelector("input");
  const preference = "wterm.updates.auto";
  let controller;
  let timer;

  try {
    automatic.checked = localStorage.getItem(preference) === "yes";
  } catch { /* 저장소가 차단된 환경에서는 현재 페이지에서만 적용한다. */ }

  function schedule() {
    clearTimeout(timer);
    if (automatic.checked) timer = setTimeout(() => refresh(true, true), 86400000);
  }

  async function refresh(remote, auto = false) {
    controller?.abort();
    const request = controller = new AbortController();
    check.disabled = true;
    if (remote) status.textContent = "GitHub에서 새 버전을 확인하고 있습니다.";
    try {
      const path = remote ? "/api/updates/check" + (auto ? "?auto=1" : "") : "/api/updates";
      const response = await fetch(path, {
        method: remote ? "POST" : "GET", signal: request.signal,
      });
      if (request.signal.aborted) return;
      if (response.status === 401) return showLogin("인증이 만료되었습니다. 다시 로그인하세요.");
      if (!response.ok) throw new Error();
      const info = await response.json();
      if (request.signal.aborted) return;
      const current = "v" + info.current;
      button.textContent = info.available ? "새 버전" : current;
      button.classList.toggle("available", info.available);
      button.title = current + " · " + (info.available ? "v" + info.latest + " 사용 가능" : "업데이트 확인");
      status.textContent = "현재 " + current + " · " + (info.error || (info.available
        ? "v" + info.latest + " 업데이트 가능"
        : info.latest ? "새 업데이트가 없습니다." : "아직 업데이트를 확인하지 않았습니다."));
      sessions.textContent = "현재 셸 " + info.shells + "개, 파일 연결 " + info.files + "개";
      dialog.querySelector(".update-command").hidden = !info.packaged;
      dialog.querySelector(".update-source").hidden = info.packaged;
    } catch {
      if (!request.signal.aborted) status.textContent = "버전 정보를 불러오지 못했습니다.";
    } finally {
      if (controller === request) {
        check.disabled = false;
        if (remote) schedule();
      }
    }
  }

  button.onclick = () => {
    dialog.showModal();
    if (!check.disabled) refresh(false);
  };
  check.onclick = () => refresh(true);
  dialog.querySelector(".dismiss").onclick = () => dialog.close();
  automatic.onchange = () => {
    try {
      localStorage.setItem(preference, automatic.checked ? "yes" : "no");
    } catch { /* 현재 페이지의 설정은 유지한다. */ }
    if (automatic.checked) refresh(true, true);
    else clearTimeout(timer);
  };
  return {
    start() {
      if (!controller) refresh(automatic.checked, automatic.checked);
    },
    stop() {
      controller?.abort();
      controller = null;
      clearTimeout(timer);
      dialog.close();
      sessions.textContent = "";
      status.textContent = "";
      button.textContent = "버전";
      button.classList.remove("available");
      button.title = "업데이트 확인";
    },
  };
}
