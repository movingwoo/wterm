// Playwright에서 합성한 키 순서만 검사한다. 사용자가 입력하는 세션에는 설치하지 않는다.
const assert = require("node:assert/strict");
const { TEST_BASE, TEST_PWD, BROWSER = "webkit", BROWSER_PATH } = process.env;
const samples = [
  ["한글 입력", ["ㅎ", "하", "한", "한ㄱ", "한그", "한글", "한글 ", "한글 ㅇ", "한글 이", "한글 입", "한글 입ㄹ", "한글 입려", "한글 입력"]],
  ["값이 있어요", ["ㄱ", "가", "갑", "값", "값ㅇ", "값이", "값이 ", "값이 ㅇ", "값이 이", "값이 있", "값이 있어", "값이 있어ㅇ", "값이 있어요"]],
  ["한글ABC123", ["ㅎ", "하", "한", "한ㄱ", "한그", "한글", "한글A", "한글AB", "한글ABC", "한글ABC1", "한글ABC12", "한글ABC123"]],
  ["가나", ["ㄱ", "가", "간", "가나"]],
  ["한글", ["ㅎ", "하", "한", "하", "한", "한ㄱ", "한그", "한글"]],
];

// 화면 두벌식은 자모 키 이벤트 뒤에 textarea를 편집한다. 받침이 다음 음절로
// 넘어갈 때는 마지막 글자를 지우고 두 글자를 한 번에 넣을 수 있다.
const keypadSamples = [
  ["한글", ["ㅎ", "하", "한", "한ㄱ", "한그", "한글"], "ㅎㅏㄴㄱㅡㄹ"],
  ["가나", ["ㄱ", "가", "간", "가나"], "ㄱㅏㄴㅏ"],
  ["하", ["ㅎ", "하", "한", "하"], "ㅎㅏㄴ\b"],
  ["하하", ["ㅎ", "하", "핳", "하하"], "ㅎㅏㅎㅏ"],
];

async function replay(area, { values, variant, keys }) {
  const tick = () => new Promise(resolve => setTimeout(resolve, 5));
  const key = (type, key, keyCode) => area.dispatchEvent(new KeyboardEvent(type, {
    key, keyCode, which: keyCode, charCode: type === "keypress" ? keyCode : 0,
    bubbles: true, cancelable: true, composed: true,
  }));
  function input(value, inputType, data, composing = false) {
    for (const type of ["beforeinput", "input"]) {
      if (type === "input") area.value = value;
      area.dispatchEvent(new InputEvent(type, {
        inputType, data, isComposing: composing, bubbles: true, composed: true,
      }));
    }
  }
  area.focus();
  if (variant === "native") {
    for (const type of ["compositionstart", "compositionupdate", "compositionend"]) {
      area.dispatchEvent(new CompositionEvent(type, { data: type === "compositionstart" ? "" : values.at(-1), bubbles: true }));
      if (type === "compositionupdate") input(values.at(-1), "insertCompositionText", values.at(-1), true);
      await tick();
    }
  } else if (variant === "keypad") {
    for (const [i, value] of values.entries()) {
      const backspace = keys[i] === "\b";
      const name = backspace ? "Backspace" : keys[i];
      const code = backspace ? 8 : 0;
      const previous = area.value;
      if (!key("keydown", name, code) || (!backspace && !key("keypress", name, name.charCodeAt(0)))) {
        throw new Error("한글 조합을 위한 브라우저 기본 편집이 취소됨");
      }
      if (!value.startsWith(previous)) input(previous.slice(0, -1), "deleteContentBackward", null);
      const insert = value.slice(area.value.length);
      if (insert) input(area.value + insert, "insertText", insert);
      key("keyup", name, code);
      await tick();
    }
  } else {
    let last = "";
    for (const value of values) {
      const data = value.slice(-1);
      if (variant === "replace") key("keydown", "Process", 229);
      if (variant === "delete" && value.length === last.length) {
        input(last.slice(0, -1), "deleteContentBackward", null);
      }
      const type = variant === "replace" && value.length === last.length ? "insertReplacementText" : "insertText";
      input(value, type, data);
      if (variant === "after") key("keydown", data, 229);
      await tick();
      if (variant !== "delete") key("keyup", data, 229);
      last = value;
    }
  }
  const text = area.value;
  key("keydown", "Enter", 13);
  key("keyup", "Enter", 13);
  await tick();
  return text;
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({executablePath: BROWSER_PATH});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 960}});
    page.setDefaultTimeout(5500);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    // Firefox의 디버그 프로토콜은 일부 WS 텍스트를 Latin-1로 보고한다.
    // 이 격리 페이지에서 send 직전의 문자열과 PTY가 출력한 결과를 각각 검사한다.
    await page.addInitScript(() => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (this.url.includes("/ws/") && typeof data === "string") {
          const frame = JSON.parse(data);
          if (frame.type === "input") window.sample += frame.data;
        }
        return send.call(this, data);
      };
    });
    await page.goto(TEST_BASE);
    await page.locator("#login-password").fill(TEST_PWD);
    await page.keyboard.press("Enter");
    await page.locator(".project").first().waitFor();
    console.log(BROWSER, browser.version());
    const trace = {values: samples[0][1].slice(0, 6), variant: "after"};
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.id = "isolated";
      const field = document.createElement("textarea");
      field.id = "plain";
      document.body.append(field, host);
      const t = window.standalone = new Terminal();
      t.open(host);
      window.emitted = "";
      t.onData(data => { window.emitted += data; });
    });
    assert.equal(await page.locator("#plain").evaluate(replay, trace), "한글");
    await page.locator("#isolated textarea").evaluate(replay, trace);
    const bare = await page.evaluate(() => {
      window.standalone.dispose();
      document.querySelector("#plain").remove();
      document.querySelector("#isolated").remove();
      return window.emitted;
    });
    console.log("textarea", "한글", "standalone xterm.js", JSON.stringify(bare));
    // 기존 프로젝트와 저장한 연결에서 실제 로컬 셸과 루프백 SSH를 각각 검사한다.
    for (const project of ["local", "demo", "saved-local", "saved-ssh"]) {
      if (project.startsWith("saved-")) {
        const row = {name: project, method: "shell", path: process.env.TEST_DIR};
        if (project === "saved-ssh") {
          row.method = "ssh";
          row.server = {name: "테스트 서버", host: "wt-probe"};
        }
        const result = await page.request.post(TEST_BASE + "/api/connections", {
          headers: {Origin: TEST_BASE}, data: row,
        });
        assert.equal(result.status(), 200);
        await page.locator(".connection-open").filter({hasText: project}).click();
      } else {
        const card = page.locator(".project").filter({hasText: project});
        await card.getByRole("button", {name: project === "local" ? "로컬 셸 열기" : "SSH 열기"}).click();
        await card.locator(".badge").waitFor();
      }
      const term = page.locator(".term-host.active");
      const screen = term.locator(".xterm-rows");
      const area = term.locator("textarea");
      await screen.filter({hasText: /[$%#] /}).waitFor();
      await area.focus();
      const setup = `stty -echo; printf 'READY-%s\\n' CLI; while IFS= read -r line; do printf 'PTY<%s>\\n' "$line"; done`;
      await page.evaluate(() => { window.sample = ""; });
      await page.keyboard.insertText(setup);
      await page.waitForFunction(command => window.sample === command, setup);
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => window.sample), setup + "\r");
      await screen.filter({hasText: "READY-CLI"}).waitFor();
      const variants = BROWSER === "webkit" ? ["keypad", "after", "replace", "delete", "native"] : ["native"];
      let lines = 0;
      for (const variant of variants) {
        for (const [expected, values, keys] of variant === "keypad" ? keypadSamples : samples) {
          await page.evaluate(() => { window.sample = ""; });
          await area.evaluate(replay, { values: variant === "native" ? [expected] : values, variant, keys });
          const sent = await page.evaluate(() => window.sample);
          assert.equal(sent, expected + "\r", project + " " + variant + " " + JSON.stringify(sent));
          lines++;
          await page.waitForFunction(n => {
            const rows = document.querySelector(".term-host.active .xterm-rows");
            return (rows.innerText.match(/PTY<[^%>]+>/g) || []).length >= n;
          }, lines);
          assert.equal((await screen.innerText()).match(/PTY<[^%>]+>/g).at(-1), "PTY<" + expected + ">");
        }
      }
      assert.equal(((await screen.innerText()).match(/PTY<[^%>]+>/g) || []).length, lines);
      await area.evaluate(field => {
        const paste = new Event("paste", {bubbles: true, cancelable: true});
        Object.defineProperty(paste, "clipboardData", {value: {getData: () => "붙여넣기"}});
        field.dispatchEvent(paste);
      });
      await page.keyboard.press("Enter");
      await screen.filter({hasText: "PTY<붙여넣기>"}).waitFor();
      const mac = await page.evaluate(() => /mac|iphone|ipad/i.test(navigator.platform));
      await page.keyboard.press(mac ? "Meta+f" : "Control+f");
      await page.locator(".search-bar input").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".search-bar input").waitFor({state: "hidden"});
      console.log(project, lines, "input + Enter, PTY OK");
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
