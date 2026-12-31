// 실제 클립보드를 건드리지 않고 브라우저가 복사할 값과 터미널이 보낼 입력을 검사한다.
const assert = require("node:assert/strict");
const viewport = require("./support/viewport.cjs");
const { BROWSER = "webkit", BROWSER_PATH, TEST_BASE, TEST_PWD } = process.env;

async function checkKeyboardClick(page) {
  // 단일 클릭을 기다리는 동안 키보드가 30행을 가려도 원래 좌표로 눌렀다 떼야 한다.
  await page.waitForFunction(() => testTerm.rows >= 30);
  const {x, y} = await page.evaluate(() => {
    const box = testTerm.element.querySelector(".xterm-screen").getBoundingClientRect();
    return {x: box.left + box.width * 5.5 / testTerm.cols, y: box.top + box.height * 29.5 / testTerm.rows};
  });
  await page.mouse.move(x, y);
  await page.evaluate(() => {
    window.sent = "";
    testTerm.onResize(() => { window.sentAtResize ??= window.sent; });
  });
  await page.mouse.click(x, y);
  await page.clock.fastForward(200);
  await viewport(page, 411);
  await page.waitForFunction(() => testTerm.rows < 30 && window.sent.endsWith("m"));
  const click = "\x1b[<0;6;30M\x1b[<0;6;30m";
  assert.equal(await page.evaluate(() => window.sent), click);
  assert.equal(await page.evaluate(() => window.sentAtResize), click);
  await viewport(page);
  await page.waitForFunction(() => testTerm.rows >= 30);

  // 누르고 있는 동안에도 같은 좌표를 유지하고, 포커스를 잃으면 크기만 맞춘다.
  await page.evaluate(() => { window.sent = ""; });
  await page.mouse.down();
  await viewport(page, 411);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await page.evaluate(() => testTerm.rows >= 30));
  await page.mouse.up();
  await page.evaluate(() => testTerm.blur());
  await page.waitForFunction(() => testTerm.rows < 30);
  await page.clock.fastForward(600);
  assert.equal(await page.evaluate(() => window.sent), "");
  await viewport(page);
}

async function check(browser, platform) {
  const mac = platform === "MacIntel";
  const page = await browser.newPage({viewport: {width: 1280, height: 800}});
  await page.clock.install();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(platform => {
    Object.defineProperty(navigator, "platform", {value: platform});
    Object.defineProperty(navigator, "userAgentData", {value: {platform}});
  }, platform);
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
  // 일반 셸에서 이미지 링크 위를 드래그하면 이전 선택과 관계없이 새로 선택한다.
  await page.evaluate(() => new Promise(resolve => testTerm.write(
    "\x1b[H\x1b[2J\x1b]8;;file:///file.png\x1b\\test-테스트-WT\x1b]8;;\x1b\\", resolve)));
  const {x, y, w} = await page.evaluate(() => {
    const box = testTerm.element.querySelector(".xterm-screen").getBoundingClientRect();
    return {x: box.left + 1, y: box.top + box.height / testTerm.rows / 2, w: box.width / testTerm.cols};
  });
  async function drag() {
    await page.mouse.move(x, y);
    await page.evaluate(() => { window.sent = ""; });
    await page.mouse.down();
    await page.mouse.move(x + 14 * w, y, {steps: 8});
    await page.mouse.up();
    await page.mouse.move(x + 19 * w, y);
    assert.equal(await page.evaluate(() => testTerm.getSelection()), "test-테스트-WT");
  }
  await drag();
  assert.equal(await page.locator(".image-viewer").count(), 0);
  await page.evaluate(() => testTerm.clearSelection());
  await page.evaluate(() => {
    // 격리한 터미널에서 Codex와 Claude의 대체 화면, 마우스와 붙여넣기 모드를 재현한다.
    window.sent = "";
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === "string" && this.url.includes("/ws/") && JSON.parse(data).type === "input") {
        const input = JSON.parse(data).data;
        window.sent += input;
        // 'Codex'를 누르는 순간 화면을 바꾸는 프로그램을 모사한다.
        if (input === "\x1b[<0;18;1M") testTerm.write("\x1b[1;16Hnew  ");
        return;
      }
      send.call(this, data);
    };
    return new Promise(resolve => testTerm.write(
      "\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?2004h" +
      "\x1b[H\x1b[2Jtest-테스트-WT Codex", resolve));
  });
  await page.evaluate(() => {
    window.copies = [];
    window.browserCopy = () => {
      const copy = new Event("copy", {bubbles: true, cancelable: true});
      Object.defineProperty(copy, "clipboardData", {value: {
        setData(type, data) { if (type === "text/plain") copies.push(data); },
      }});
      return !document.activeElement.dispatchEvent(copy);
    };
  });
  await drag();
  if (!mac) {
    // 단축키 자체가 복사를 요청해야 한다. 시스템 클립보드에 쓰지 않도록
    // 브라우저 명령만 대체하고 기본 동작은 xterm의 키 처리 뒤에 차단한다.
    await page.evaluate(() => {
      document.execCommand = action => action === "copy" && browserCopy();
      document.addEventListener("keydown", event => {
        if (event.isTrusted && event.ctrlKey && event.code === "KeyC") {
          window.cancelled = event.defaultPrevented;
          event.preventDefault();
        }
      });
    });
    await page.keyboard.press("Control+c");
    assert.deepEqual(await page.evaluate(() => ({
      copies, sent, cancelled, selected: testTerm.hasSelection(),
    })), {copies: ["test-테스트-WT"], sent: "", cancelled: true, selected: false});
    await page.keyboard.press("Control+c");
    assert.equal(await page.evaluate(() => window.sent), "\x03");
    await drag();
    await page.evaluate(() => {
      document.execCommand = () => false;
      window.copies = [];
    });
    await page.keyboard.press("Control+c");
    assert.equal(await page.evaluate(() => window.cancelled), false);
  }
  const copied = await page.evaluate(async mac => {
    const key = new KeyboardEvent("keydown", {
      key: mac ? "c" : "ㅊ", code: "KeyC", keyCode: 67, ctrlKey: !mac, metaKey: mac,
      bubbles: true, cancelable: true,
    });
    const allowed = testTerm.textarea.dispatchEvent(key);
    // 기본 copy 이벤트가 keydown과 다른 작업에서 도착해도 선택이 남아 있어야 한다.
    await new Promise(resolve => setTimeout(resolve, 0));
    browserCopy();
    return {allowed, copies, sent};
  }, mac);
  assert.deepEqual(copied, {allowed: true, copies: ["test-테스트-WT"], sent: ""});
  assert.equal(await page.evaluate(() => testTerm.hasSelection()), mac);
  // 1003 모드의 포인터 이동만 제외하고 첫 클릭부터 지연 전송까지 검사한다.
  await page.mouse.move(x + 17 * w, y);
  await page.evaluate(() => { window.sent = ""; });
  await page.mouse.dblclick(x + 17 * w, y, {delay: 40});
  await page.clock.fastForward(600);
  assert.deepEqual(await page.evaluate(() => ({
    text: testTerm.getSelection(), sent,
  })), {text: "Codex", sent: ""});
  await page.mouse.click(x + 17 * w, y, {button: "right"});
  assert.deepEqual(await page.evaluate(() => {
    browserCopy();
    return {text: copies.at(-1), sent};
  }), {text: "Codex", sent: ""});
  await page.mouse.click(x + 17 * w, y, {clickCount: 3});
  await page.clock.fastForward(600);
  assert.deepEqual(await page.evaluate(() => ({
    text: testTerm.getSelection(), sent,
  })), {text: "test-테스트-WT Codex", sent: ""});
  await page.mouse.click(x + 20 * w, y);
  await page.clock.fastForward(600);
  const click = await page.evaluate(() => window.sent);
  assert.equal(click, "\x1b[<0;21;1M\x1b[<0;21;1m");
  // 보류 중 입력을 받으면 클릭이 먼저 전달되고, 포커스를 잃으면 취소된다.
  await page.evaluate(() => { window.sent = ""; });
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.press("a");
  assert.equal(await page.evaluate(() => window.sent), click + "a");
  await page.mouse.down();
  await page.mouse.up();
  await page.evaluate(() => {
    testTerm.blur();
    testTerm.focus();
  });
  await page.clock.fastForward(600);
  assert.equal(await page.evaluate(() => window.sent), click + "a");
  await page.evaluate(() => { window.sent = ""; });
  await page.keyboard.press("Control+c");
  assert.equal(await page.evaluate(() => window.sent), "\x03");
  await page.keyboard.down("Control");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10 * w, y, {steps: 4});
  await page.mouse.up();
  await page.keyboard.up("Control");
  assert.match(await page.evaluate(() => window.sent), /\x1b\[<48;\d+;1M/);
  assert.equal(await page.evaluate(() => testTerm.hasSelection()), false);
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
  if (mac) await checkKeyboardClick(page);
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
    for (const platform of ["MacIntel", "Win32", "Linux x86_64"]) await check(browser, platform);
    console.log(BROWSER, "TUI selection, copy, mouse click, interrupt, paste and narrow copy dialog OK");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
