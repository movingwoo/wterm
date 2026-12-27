import { button, element } from "./sftp-ui.js";

export const errors = {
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

export function errorText(error) {
  return errors[error.message] || errors.io;
}

export function createSftpPrompts(host, note) {
  const trust = element("section");
  trust.className = "sftp-trust";
  trust.hidden = true;
  let socket;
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

  function handle(connection, result) {
    socket = connection;
    if (result.type === "host-key") confirmHost(result);
    if (result.type === "password") {
      note.textContent = "접속할 서버의 비밀번호를 입력하세요. 저장하지 않습니다.";
      login.hidden = false;
      if (host.classList.contains("active")) secret.focus();
    }
  }

  function reset() {
    trust.hidden = login.hidden = true;
    trust.replaceChildren();
    secret.value = "";
    socket = null;
  }
  return { trust, login, handle, reset };
}
