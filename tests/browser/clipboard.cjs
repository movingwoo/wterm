// 실제 클립보드를 건드리지 않고 브라우저가 복사할 값과 터미널이 보낼 입력을 검사한다.
const assert = require("node:assert/strict");
const { BROWSER = "webkit", BROWSER_PATH, TEST_BASE, TEST_PWD } = process.env;

async function check(browser, mac) {
  const page = await browser.newPage({viewport: {width: 1280, height: 800}});
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(mac => {
    const platform = mac ? "MacIntel" : "Win32";
    Object.defineProperty(navigator, "platform", {value: platform});
    Object.defineProperty(navigator, "userAgentData", {value: {platform}});
  }, mac);
  await page.goto(TEST_BASE);
  await page.locator("#login-password").fill(TEST_PWD);
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const open = Terminal.prototype.open;
    Terminal.prototype.open = function (host) {
      window.testTerm = this;
      return open.call(this, host);
    };
  });
  await page.locator(".project").filter({hasText: "local"}).locator(".shell-row button").click();
  await page.locator(".xterm-rows").filter({hasText: /[$%#] /}).waitFor();
  // 화면 크기가 바뀌어도 대화형 셸 프롬프트가 테스트 화면을 덮지 않게 한다.
  await page.keyboard.insertText("stty -echo; printf 'READY-%s' COPY; cat >/dev/null");
  await page.keyboard.press("Enter");
  await page.locator(".xterm-rows").filter({hasText: "READY-COPY"}).waitFor();
  await page.evaluate(() => {
    // 격리한 터미널에서 Codex와 Claude의 대체 화면, 마우스와 붙여넣기 모드를 재현한다.
    window.sent = "";
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === "string" && this.url.includes("/ws/") && JSON.parse(data).type === "input") {
        window.sent += JSON.parse(data).data;
        return;
      }
      send.call(this, data);
    };
    return new Promise(resolve => testTerm.write(
      "\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[?2004h\x1b[H\x1b[2Jtest-테스트-WT", resolve));
  });
  const {x, y, w} = await page.evaluate(() => {
    const box = testTerm.element.querySelector(".xterm-screen").getBoundingClientRect();
    return {x: box.left + 1, y: box.top + box.height / testTerm.rows / 2, w: box.width / testTerm.cols};
  });
  await page.mouse.move(x, y);
  await page.evaluate(() => { window.sent = ""; });
  await page.mouse.down();
  await page.mouse.move(x + 14 * w, y, {steps: 8});
  await page.mouse.up();
  await page.mouse.move(x + 19 * w, y);
  const copied = await page.evaluate(mac => {
    const key = new KeyboardEvent("keydown", {
      key: "c", code: "KeyC", ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true,
    });
    const allowed = testTerm.textarea.dispatchEvent(key);
    let text;
    const copy = new Event("copy", {bubbles: true, cancelable: true});
    Object.defineProperty(copy, "clipboardData", {value: {
      setData(type, data) { if (type === "text/plain") text = data; },
    }});
    testTerm.textarea.dispatchEvent(copy);
    return {allowed, text, sent};
  }, mac);
  assert.deepEqual(copied, {allowed: true, text: "test-테스트-WT", sent: ""});
  await page.mouse.click(x + 20 * w, y);
  const click = await page.evaluate(() => window.sent);
  assert.match(click, /\x1b\[<0;\d+;1M\x1b\[<0;\d+;1m/);
  await page.evaluate(() => { window.sent = ""; });
  await page.keyboard.press("Control+c");
  assert.equal(await page.evaluate(() => window.sent), "\x03");
  const pasted = await page.evaluate(() => {
    window.sent = "";
    const paste = new Event("paste", {bubbles: true, cancelable: true});
    Object.defineProperty(paste, "clipboardData", {value: {getData: () => "붙여\n넣기"}});
    testTerm.textarea.dispatchEvent(paste);
    return window.sent;
  });
  assert.equal(pasted, "\x1b[200~붙여\r넣기\x1b[201~");
  await page.setViewportSize({width: 390, height: 844});
  await page.locator("#sidebar-toggle").click();
  await page.locator(".pane-copy-btn").click();
  const field = page.locator("#terminal-copy textarea");
  assert.match(await field.inputValue(), /test-테스트-WT/);
  await field.evaluate(field => {
    field.setSelectionRange(5, 8);
    document.execCommand = action => {
      window.copiedText = action === "copy" && field.value.slice(field.selectionStart, field.selectionEnd);
      return true;
    };
  });
  await page.locator(".copy-selected").click();
  assert.equal(await page.evaluate(() => window.copiedText), "테스트");
  assert.equal(await field.inputValue(), "");
  assert.deepEqual(errors, []);
  const ended = await page.request.post(TEST_BASE + "/api/session/end?project=local", {
    headers: {Origin: TEST_BASE},
  });
  assert.equal((await ended.json()).ended, true);
  await page.close();
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({executablePath: BROWSER_PATH});
  try {
    for (const mac of [true, false]) await check(browser, mac);
    console.log(BROWSER, "TUI selection, copy, mouse click, interrupt, paste and narrow copy dialog OK");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
