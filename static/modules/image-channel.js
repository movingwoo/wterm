// 셸과 파일 탭마다 하나씩 필요할 때만 연결한다. 원본 소켓의 ID는 새로
// 접속할 때마다 바뀐다. 다른 세션으로 이전 이미지 요청을 넘기지 않는다.
export function createImageChannel(id, reusableFiles, showLogin) {
  let socket = null;
  let pending = null;
  let closed = false;

  function disconnect(code = "source") {
    socket?.close();
    socket = null;
    pending?.fail(code);
  }

  function connect() {
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(scheme + "://" + location.host + "/api/images/ws");
    ws.binaryType = "arraybuffer";
    socket = ws;
    ws.onopen = () => {
      if (socket === ws) pending?.send();
    };
    ws.onmessage = ({ data }) => {
      if (socket !== ws || !pending) return;
      if (data instanceof ArrayBuffer) return pending.done(data);
      const message = JSON.parse(data);
      if (message.type === "host-key" || message.type === "password") {
        pending.prompts.handle(ws, message);
      } else {
        pending.fail(message.code || "io");
      }
    };
    ws.onclose = event => {
      if (socket !== ws) return;
      socket = null;
      pending?.fail(event.reason || (event.code === 4404 ? "source" : "connection"));
      if (event.code === 4401) showLogin("인증이 만료되었습니다. 다시 로그인하세요.");
    };
  }

  function read(path, prompts, signal) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error("source"));
      if (pending) return reject(new Error("busy"));
      const cancel = () => disconnect("cancelled");
      const finish = () => {
        signal.removeEventListener("abort", cancel);
        pending = null;
        prompts.reset();
      };
      if (!socket || socket.readyState >= WebSocket.CLOSING) connect();
      pending = {
        prompts,
        send: () => socket.send(JSON.stringify({ source: id, path, reuse: reusableFiles() })),
        done(data) { finish(); resolve(data); },
        fail(code) { finish(); reject(new Error(code)); },
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (socket.readyState === WebSocket.OPEN) pending.send();
    });
  }
  return { id, read, dispose() { closed = true; disconnect(); } };
}
