// 같은 탭을 실제 PTY와 SFTP에 붙인 채 창의 배치만 바꾼다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { TEST_BASE, TEST_PWD, TEST_DIR, BROWSER = "webkit", BROWSER_PATH, SHOTS } = process.env;

async function login(page) {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url);
        if (!url.endsWith("/projects/ws")) sockets.push(this);
      }
      send(data) {
        if (this.url.includes("/ws/") && typeof data === "string") {
          const message = JSON.parse(data);
          if (message.type === "resize") this.sizes = [...(this.sizes || []), message];
          if (message.type === "input") this.inputs = (this.inputs || 0) + 1;
        }
        super.send(data);
      }
    };
  });
  await page.goto(TEST_BASE);
  await page.locator("#login-password").fill(TEST_PWD);
  await page.keyboard.press("Enter");
  return errors;
}

async function check(page) {
  const errors = await login(page);
  const shot = name => SHOTS && page.screenshot({path: path.join(SHOTS, name + "-" + BROWSER + ".png")});
  const all = page.locator(".pane");
  const files = page.locator(".tab:has(.tab-agent.sftp)");
  const shell = name => page.locator(".tab:has(.tab-agent.shell)").filter({hasText: name});
  const pane = tab => all.filter({has: tab});
  const guide = (tab, side) => pane(tab).locator('.dock-pad [data-direction="' + side + '"]');
  const local = shell("local"), ssh = shell("demo"), logs = shell("logs");
  async function open(name) {
    await page.locator(".project").filter({hasText: name}).locator(".shell-row button").first().click();
    await pane(shell(name)).locator(".term-host.active .xterm-rows").filter({hasText: /[$%#] /}).waitFor();
  }
  async function move(tab, target, side) {
    await tab.locator(".tab-move").click();
    await guide(target, side).click();
  }
  async function startDrag(tab) {
    const label = tab.locator(".tab-name");
    await label.scrollIntoViewIfNeeded();
    const box = await label.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 35, {steps: 3});
    await page.locator(".pane-guide").first().waitFor();
  }
  async function drop(target, side) {
    const box = await guide(target, side).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {steps: 5});
    await pane(target).locator('.pane-guide[data-preview="' + side + '"]').waitFor();
    await page.mouse.up();
    await page.locator(".pane-guide").first().waitFor({state: "detached"});
  }
  async function geometry() {
    return Promise.all([local, ssh, files].map(tab => pane(tab).boundingBox()));
  }
  async function dragBar(bar, dx, dy) {
    const box = await bar.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, {steps: 6});
    await page.mouse.up();
  }
  async function assertSockets(count) {
    assert.deepEqual(await page.evaluate(() => sockets.map(s => s.readyState)), Array(count).fill(1));
  }

  await open("local");
  await open("demo");
  await page.locator(".open-files").click();
  await page.locator(".sftp-list").getByText("새 폴더").waitFor();
  await assertSockets(3);
  await files.locator(".tab-move").click();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".pane-guide").count(), 0);
  await files.locator(".tab-move").click();
  await page.locator(".project").filter({hasText: "logs"}).locator(".shell-row button").click();
  assert.equal(await logs.count(), 0);
  assert.equal(await page.locator(".pane-guide").count(), 0);
  await startDrag(ssh);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await startDrag(files);
  await page.mouse.move(8, 12);
  await page.mouse.up();
  assert.equal(await all.count(), 1);
  assert.equal(await files.getAttribute("aria-selected"), "true");
  assert.equal(await page.locator(".pane-guide").count(), 0);

  await move(ssh, local, "right");
  await move(files, ssh, "bottom");
  const three = await geometry();
  assert.equal(await all.count(), 3);
  assert.ok(three[0].x < three[1].x && three[1].x === three[2].x);
  assert.ok(three[0].height > three[1].height && three[1].y < three[2].y);
  await pane(local).locator(".pane-merge-btn").click();
  assert.equal(await all.count(), 1);
  assert.equal(new URL(page.url()).hash, "#demo/sftp");
  await startDrag(ssh);
  await drop(local, "right");
  await startDrag(files);
  await shot("dock");
  await drop(ssh, "bottom");
  assert.deepEqual(await geometry(), three);
  console.log("cancel, button and pointer docking, merge and focused hash OK");

  const widthBar = page.locator('.splitter[aria-orientation="vertical"]');
  const heightBar = page.locator('.splitter[aria-orientation="horizontal"]');
  await dragBar(widthBar, -90, 0);
  await dragBar(heightBar, 0, 60);
  const resized = await geometry();
  assert.ok(resized[0].width < three[0].width && resized[1].height > three[1].height);
  await shot("three");
  await ssh.locator(".tab-name").dblclick();
  assert.deepEqual(await pane(ssh).boundingBox(), await page.locator("#panes").boundingBox());
  const full = await page.evaluate(() => sockets[1].sizes.at(-1));
  assert.ok(await local.isHidden());
  await ssh.locator(".tab-name").dblclick();
  assert.deepEqual(await geometry(), resized);
  await assertSockets(3);
  const size = await page.evaluate(() => sockets[1].sizes.at(-1));
  assert.ok(size.rows < full.rows && size.cols < full.cols);
  await page.keyboard.insertText("printf 'PTY-%s ' REMOTE; stty size");
  await page.keyboard.press("Enter");
  await pane(ssh).locator(".xterm-rows").filter({hasText: "PTY-REMOTE " + size.rows + " " + size.cols}).waitFor();
  assert.equal(await page.evaluate(() => sockets[0].inputs || 0), 0);
  for (const [tab, text] of [[local, "local"], [ssh, "REMOTE"]]) {
    await pane(tab).locator(".pane-search-btn").click();
    await pane(tab).locator(".search-bar input").fill(text);
  }
  assert.deepEqual(await page.locator(".search-bar:not([hidden]) input").evaluateAll(els => els.map(el => el.value)),
    ["local", "REMOTE"]);
  await page.keyboard.press("Escape");
  assert.ok(await pane(local).locator(".search-bar").isVisible());
  await pane(local).locator(".search-bar input").press("Escape");
  assert.equal(await page.locator(".search-bar:visible").count(), 0);
  console.log("independent split ratios, maximize and restore, PTY size, focus and search OK");

  await pane(local).locator(".pane-split-btn").click();
  await guide(local, "top").click();
  await page.locator(".pane.empty.focused").waitFor();
  await open("logs");
  assert.equal(await all.count(), 4);
  assert.equal(await page.locator(".pane-split-btn:visible").count(), 0);
  assert.ok((await pane(logs).boundingBox()).y < (await pane(local).boundingBox()).y);
  await shot("four");
  await assertSockets(4);
  // 다른 창이 최대화된 동안 도착한 출력은 복원할 때 읽은 것으로 처리한다.
  await page.keyboard.insertText("while [ ! -e ready ]; do sleep 0.1; done; printf 'LOG-%s' READY");
  await page.keyboard.press("Enter");
  await ssh.locator(".tab-name").dblclick();
  fs.writeFileSync(path.join(TEST_DIR, "ready"), "");
  await page.locator(".tab.unread").filter({hasText: "logs"}).waitFor({state: "attached"});
  await ssh.locator(".tab-name").dblclick();
  assert.equal(await page.locator(".tab.unread").count(), 0);
  await pane(logs).locator(".xterm-rows").filter({hasText: "LOG-READY"}).waitFor();

  // 첫 청크가 원격에 도착한 뒤에만 두 번째 청크 읽기를 보류한다.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    const resume = new Promise(resolve => { window.resumeUpload = resolve; });
    let reads = 0;
    Blob.prototype.arrayBuffer = async function () {
      if (++reads === 2) {
        window.inFlight = true;
        await resume;
      }
      return read.call(this);
    };
  });
  const bytes = Buffer.alloc(512 * 1024, 37);
  await page.locator('.sftp input[type="file"]').setInputFiles({
    name: "옮기는 중.bin", mimeType: "application/octet-stream", buffer: bytes,
  });
  await page.waitForFunction(() => window.inFlight);
  await local.locator(".tab-name").click();
  await page.keyboard.insertText("printf 'LOCAL-%s' UPLOADING");
  await page.keyboard.press("Enter");
  await pane(local).locator(".xterm-rows").filter({hasText: "LOCAL-UPLOADING"}).waitFor();
  await files.locator(".tab-move").click();
  assert.deepEqual(await page.locator(".dock-pad button").evaluateAll(els => els.map(el => el.dataset.direction)),
    ["center", "center", "center"]);
  await guide(logs, "center").click();
  assert.equal(await all.count(), 3);
  assert.equal(await pane(logs).locator(".tab").count(), 2);
  await files.locator(".tab-name").dblclick();
  await page.locator(".maximized .pane-split-btn").click();
  await pane(files).locator(".pane-merge-btn").click();
  await page.evaluate(() => resumeUpload());
  await page.locator(".sftp-footer").filter({hasText: "업로드 완료"}).waitFor();
  assert.deepEqual(fs.readFileSync(path.join(TEST_DIR, "옮기는 중.bin")), bytes);
  await assertSockets(4);
  assert.equal(await all.count(), 1);
  console.log("four panes, center-only docking, live SFTP upload through reparent and merge OK");

  await move(ssh, local, "left");
  await move(logs, local, "top");
  await logs.locator(".tab-close").click();
  assert.equal(await all.count(), 2);
  assert.equal((await pane(local).boundingBox()).height, (await pane(ssh).boundingBox()).height);
  await move(files, local, "bottom");
  await local.locator(".tab-name").click();
  await open("logs");
  await page.keyboard.insertText("while [ ! -e notify ]; do sleep 0.05; done; printf 'HIDDEN-%s\\007\\n' BELL");
  await page.keyboard.press("Enter");
  await ssh.locator(".tab-name").dblclick();
  fs.writeFileSync(path.join(TEST_DIR, "notify"), "");
  const waiting = page.locator(".tab.unread.bell").filter({hasText: "logs"});
  await waiting.waitFor({state: "attached"});
  // 사이드바에서 숨은 창의 다른 탭을 고르면 기존 탭은 아직 읽지 않았다.
  await open("local");
  assert.equal(await waiting.count(), 1);
  assert.equal(await logs.getAttribute("aria-selected"), "false");
  await logs.locator(".tab-name").click();
  assert.equal(await waiting.count(), 0);
  await pane(logs).locator(".pane-search-btn").click();
  await pane(logs).locator(".search-bar input").fill("HIDDEN-BELL");
  const result = pane(local).locator(".search-result");
  await result.getByText("1/1").waitFor();
  await ssh.locator(".tab-name").click();
  await logs.locator(".tab-close").click();
  await result.getByText("없음").waitFor();
  assert.equal(new URL(page.url()).hash, "#demo/shell");
  await pane(local).locator(".search-bar input").press("Escape");
  console.log("hidden unread and BEL survive tab selection, unfocused search refreshes on close OK");

  await ssh.locator(".tab-name").dblclick();
  await page.setViewportSize({width: 899, height: 760});
  await page.waitForFunction(() => document.querySelectorAll(".pane").length === 1);
  assert.equal(await page.locator(".splitter, .pane-guide, .tab-move:visible, .pane-split-btn:visible").count(), 0);
  assert.equal(await ssh.getAttribute("aria-selected"), "true");
  assert.equal(new URL(page.url()).hash, "#demo/shell");
  await page.setViewportSize({width: 900, height: 760});
  await page.locator(".pane-split-btn").waitFor();
  assert.equal(await all.count(), 1);
  await page.locator('button[data-theme="light"]').click();
  for (let i = 0; i < 3; i++) {
    await pane(ssh).locator(".pane-split-btn").click();
    await guide(ssh, "right").hover();
    await pane(ssh).locator('.pane-guide[data-preview="right"]').waitFor();
    assert.ok(await guide(ssh, "right").evaluate(el => document.activeElement === el));
    await page.keyboard.press("Enter");
    assert.equal(await page.locator(".pane-group.columns").count(), i + 1);
  }
  assert.ok(await all.evaluateAll(els => els.length === 4 && els.every(el => el.clientWidth >= 130)));
  const narrow = pane(ssh);
  assert.ok(await ssh.locator(".tab-name").evaluate(el => el.clientWidth >= el.scrollWidth && el.clientWidth > 20));
  await narrow.locator(".pane-search-btn").click();
  const search = narrow.locator(".search-bar");
  await search.locator("input").fill("REMOTE");
  assert.ok(await search.evaluate(el => {
    const input = el.querySelector("input");
    const style = getComputedStyle(input);
    const textWidth = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const box = el.getBoundingClientRect();
    return textWidth > 60 && el.scrollWidth <= el.clientWidth && [...el.querySelectorAll("button")].every(btn => {
      const r = btn.getBoundingClientRect();
      return r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom;
    });
  }));
  await shot("four-narrow");
  await search.locator("button").last().click();
  assert.ok(await search.isHidden());
  const rootBar = page.locator("#panes > .pane-group > .splitter");
  const measure = () => rootBar.evaluate(bar => {
    const parent = bar.parentElement.getBoundingClientRect();
    const rect = bar.getBoundingClientRect();
    const actual = (rect.left - parent.left) / (parent.width - rect.width);
    const aria = key => Number(bar.getAttribute("aria-value" + key)) / 100;
    return {actual, min: aria("min"), now: aria("now"), max: aria("max"),
      saved: Number(localStorage.getItem("wterm.split.ratio"))};
  });
  const before = await measure();
  assert.ok(before.min > 0.69 && before.max < 0.78 && Math.abs(before.now - before.actual) < 0.002);
  await rootBar.press("ArrowRight");
  const after = await measure();
  assert.ok(Math.abs(after.actual - before.actual - 0.05) < 0.002);
  assert.ok(Math.abs(after.now - after.actual) < 0.002 && Math.abs(after.saved - after.actual) < 0.002);
  await rootBar.press("ArrowRight");
  const limit = await measure();
  assert.ok(Math.abs(limit.actual - limit.max) < 0.002 && Math.abs(limit.saved - limit.max) < 0.002);
  console.log("pointer preview and Enter, four narrow tab labels, search and splitter bounds OK");
  await pane(ssh).locator(".pane-merge-btn").click();
  if (BROWSER === "chromium") {
    await page.setViewportSize({width: 1200, height: 760});
    await move(ssh, local, "bottom");
    await move(files, local, "right");
    await pane(ssh).locator(".pane-split-btn").click();
    await guide(ssh, "left").click();
    await ssh.locator(".tab-name").click();
    assert.equal(await all.count(), 4);
    await files.locator(".tab-move").click();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await page.waitForFunction(() => matchMedia("(pointer: coarse)").matches &&
      document.querySelectorAll(".pane").length === 2);
    assert.equal(await page.locator(".pane-guide, .pane-split-btn:visible").count(), 0);
    assert.equal(await page.locator(".pane-group.rows > .pane").count(), 2);
    assert.equal(await pane(local).locator(".tab").count(), 2);
    assert.equal(await pane(ssh).locator(".tab").count(), 1);
    assert.equal(new URL(page.url()).hash, "#demo/shell");
    await cdp.send("Emulation.setTouchEmulationEnabled", {enabled: false});
    await pane(ssh).locator(".pane-split-btn").waitFor();
    assert.equal(await all.count(), 2);
    await cdp.detach();
  }
  assert.deepEqual(await page.evaluate(() => sockets.slice(0, 2).map(s => Math.min(...s.sizes.map(size => size.cols)) > 2)),
    [true, true]);
  assert.deepEqual(errors, []);
  for (const name of ["local", "logs", "demo"]) {
    const result = await page.request.post(TEST_BASE + "/api/session/end?project=" + name, {headers: {Origin: TEST_BASE}});
    assert.equal(result.status(), 200);
  }
  console.log("closing last tab, narrow collapse, exact 900px threshold OK");
}

async function checkTablet(page) {
  const errors = await login(page);
  const panes = page.locator(".pane");
  const local = page.locator(".tab").filter({hasText: "local"});
  const files = page.locator(".tab:has(.tab-agent.sftp)");
  const pane = tab => panes.filter({has: tab});
  const keyBar = page.locator("#key-bar");
  const drawer = page.locator("#sidebar-toggle");
  const split = page.locator(".pane-split-btn:visible");
  const direction = side => page.locator('.dock-pad [data-direction="' + side + '"]');
  const shot = name => SHOTS && page.screenshot({
    path: path.join(SHOTS, name + "-" + BROWSER + ".png"), animations: "disabled",
  });
  const open = async name => {
    await page.locator(".project").filter({hasText: name}).locator(".shell-row button").first().tap();
    const target = pane(page.locator(".tab").filter({hasText: name}));
    await target.locator(".term-host.active .xterm-rows").filter({hasText: /[$%#] /}).waitFor();
    assert.equal(await drawer.getAttribute("aria-expanded"), "false");
  };
  async function swipe(x, y, dx, dy) {
    const cdp = await page.context().newCDPSession(page);
    for (let i = 0; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: i ? "touchMove" : "touchStart", touchPoints: [{x: x + dx * i / 6, y: y + dy * i / 6}],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    await cdp.detach();
  }
  async function resize(vertical) {
    const bar = page.locator(".splitter");
    const box = await bar.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    assert.ok((vertical ? box.width : box.height) >= 24);
    const dx = vertical ? 70 : 0, dy = vertical ? 0 : 70;
    if (BROWSER === "chromium") {
      await swipe(x, y, dx, dy);
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, {steps: 6});
      await page.mouse.up();
    }
    const after = await bar.boundingBox();
    assert.ok(Math.abs(after.x - box.x - dx) < 3 && Math.abs(after.y - box.y - dy) < 3);
  }

  assert.ok(await page.evaluate(() => matchMedia("(pointer: coarse)").matches));
  await open("local");
  await split.tap();
  await page.locator(".pane-guide").tap({position: {x: 60, y: 70}});
  assert.equal(await page.locator(".pane-guide").count(), 0);
  await split.tap();
  assert.equal(await page.locator(".dock-pad button").count(), 4);
  await direction("right").tap();
  await page.locator(".pane.empty.focused").waitFor();
  assert.equal(await split.count(), 0);
  assert.ok(await keyBar.isHidden());
  assert.equal(await page.evaluate(() => sockets.length), 1);
  await drawer.tap();
  await open("demo");
  await keyBar.waitFor();
  await resize(true);
  await shot("tablet-shells");
  const ctrl = keyBar.getByText("Ctrl", {exact: true});
  await page.locator(".pane.focused .xterm-helper-textarea").evaluate(field => {
    field.focus();
    window.lostFocus = false;
    field.addEventListener("blur", () => { window.lostFocus = true; }, {once: true});
  });
  await ctrl.tap();
  assert.equal(await ctrl.getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(() => lostFocus), false);
  await local.locator(".tab-name").tap();
  assert.equal(await ctrl.getAttribute("aria-pressed"), "false");
  const inputs = () => page.evaluate(() => sockets.map(s => s.inputs || 0));
  const before = await inputs();
  await keyBar.getByText("^C").tap();
  assert.deepEqual(await inputs(), [before[0] + 1, before[1]]);
  fs.writeFileSync(path.join(TEST_DIR, "1.txt"), "");
  await drawer.tap();
  await page.locator(".open-files").tap();
  await page.locator(".sftp-list").getByText("새 폴더").waitFor();
  assert.ok(await keyBar.isHidden());
  await files.locator(".tab-move").tap();
  assert.deepEqual(await page.locator(".dock-pad button").evaluateAll(els => els.map(el => el.dataset.direction)),
    ["center"]);
  await direction("center").tap();
  assert.equal(await pane(local).locator(".tab").count(), 1);
  assert.equal(await pane(files).locator(".tab").count(), 2);
  await shot("tablet-files");
  if (BROWSER === "chromium") {
    // 탭 줄을 손가락으로 밀 때는 이동 가이드가 열리지 않아야 한다.
    const strip = pane(files).locator(".tab-bar");
    const left = await strip.evaluate(el => el.scrollLeft);
    const name = await files.locator(".tab-name").boundingBox();
    await swipe(name.x + 4, name.y + 6, 80, 0);
    assert.ok(await strip.evaluate(el => el.scrollLeft) < left);
    assert.equal(await page.locator(".pane-guide").count(), 0);
  }
  await pane(local).locator(".xterm-screen").tap();
  await keyBar.waitFor();
  assert.equal(new URL(page.url()).hash, "#local/shell");
  await files.locator(".tab-name").tap();
  assert.ok(await keyBar.isHidden());
  await pane(files).locator(".pane-merge-btn").tap();
  assert.equal(await panes.count(), 1);
  await files.locator(".tab-move").tap();
  await direction("bottom").tap();
  assert.ok((await pane(files).boundingBox()).y > (await pane(local).boundingBox()).y);
  // 키 바가 사라지면서 아래 창이 밀려도 터치한 파일이 선택돼야 한다.
  await local.locator(".tab-name").tap();
  await keyBar.waitFor();
  await page.locator(".sftp-name").filter({hasText: "1.txt"}).tap();
  assert.ok(await page.getByRole("checkbox", {name: "1.txt 선택"}).isChecked());
  assert.ok(await keyBar.isHidden());
  await resize(false);
  await shot("tablet-rows");
  await files.locator(".tab-move").tap();
  await direction("center").waitFor();
  await page.setViewportSize({width: 899, height: 1024});
  await page.waitForFunction(() => document.querySelectorAll(".pane").length === 1);
  assert.equal(await page.locator(".pane-guide, .tab-move:visible, .pane-split-btn:visible").count(), 0);
  assert.equal(new URL(page.url()).hash, "#demo/sftp");
  await page.setViewportSize({width: 1024, height: 768});
  await split.waitFor();
  assert.equal(await panes.count(), 1);
  assert.deepEqual(await page.evaluate(() => sockets.map(s => s.readyState)), [1, 1, 1]);
  assert.deepEqual(errors, []);
  for (const name of ["local", "demo"]) {
    const result = await page.request.post(TEST_BASE + "/api/session/end?project=" + name, {headers: {Origin: TEST_BASE}});
    assert.equal(result.status(), 200);
  }
  console.log("tablet split, touch buttons, resize, key routing, file tab and rotation OK");
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({executablePath: BROWSER_PATH});
  try {
    await check(await browser.newPage({viewport: {width: 1440, height: 900}, colorScheme: "dark"}));
    await checkTablet(await browser.newPage({viewport: {width: 900, height: 768}, hasTouch: true}));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
