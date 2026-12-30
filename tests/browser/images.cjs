// 프롬프트에 찍힌 경로 텍스트가 아니라 OSC 8이 가리키는 파일만 연다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { TEST_BASE, TEST_PWD, TEST_DIR, BROWSER = "webkit", BROWSER_PATH, SHOTS } = process.env;

async function check(page, touch) {
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); console.error(e); });
  page.setDefaultTimeout(8000);
  const shot = name => SHOTS && page.screenshot({
    path: path.join(SHOTS, name + "-" + BROWSER + ".png"), animations: "disabled",
  });
  await page.addInitScript(() => {
    window.inputs = [];
    window.WebSocket = class extends WebSocket {
      send(data) {
        if (this.url.includes("/ws/") && typeof data === "string") inputs.push(JSON.parse(data).data);
        super.send(data);
      }
    };
  });
  await page.goto(TEST_BASE);
  const name = "새 그림 #1 10.03.25\u202fAM.png";
  const file = path.join(TEST_DIR, name);
  async function write(width) {
    const data = await page.evaluate(width => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = 720;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#1c3456";
      ctx.fillRect(0, 0, width, 720);
      ctx.fillStyle = "#75dac4";
      ctx.beginPath();
      ctx.arc(width / 2, 360, 160, 0, 2 * Math.PI);
      ctx.fill();
      return canvas.toDataURL().split(",")[1];
    }, width);
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }
  await write(1600);
  const link = "\x1b]8;;file://shell.invalid" + encodeURIComponent(file).replaceAll("%2F", "/") +
    "\x1b\\결과 보기\x1b]8;;\x1b\\";
  fs.writeFileSync(path.join(TEST_DIR, "links.bin"),
    "\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[2J\x1b[H" + link + "\r\n");
  await page.locator("#login-password").fill(TEST_PWD);
  await page.keyboard.press("Enter");
  const viewer = page.locator(".image-viewer.active");
  const image = page.locator(".tab:has(.tab-agent.image)");
  const shell = page.locator(".tab:has(.tab-agent.shell)");
  const row = page.locator(".term-host.active .xterm-rows > div").filter({hasText: "결과 보기"});
  const bar = viewer.locator(".image-bar");
  const scale = viewer.locator(".image-scale");
  const canvas = viewer.locator("canvas");
  async function open(project) {
    await page.locator(".project").filter({hasText: project}).locator(".shell-row button").first().click();
    if (touch) return row.waitFor(); // 기존 셸에 다시 붙어 replay된 링크를 탭한다.
    await page.locator(".term-host.active .xterm-rows").filter({hasText: /[$%#] /}).waitFor();
    await page.locator(".term-host.active textarea").focus();
    await page.keyboard.insertText("stty -echo; cat links.bin; cat >/dev/null");
    await page.keyboard.press("Enter");
    await row.waitFor();
    await page.evaluate(() => { inputs.length = 0; });
  }
  const button = label => bar.getByRole("button", {name: label, exact: true}).click();
  const ready = width => bar.getByText(width + " × 720", { exact: false }).waitFor();
  await open("local");
  const box = await row.boundingBox();
  const x = box.x + 12, y = box.y + box.height / 2;
  if (touch) {
    await page.touchscreen.tap(x, y);
    await ready(1600);
    assert.ok(await page.locator("#key-bar").isHidden());
    assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth));
    await shot("image-touch");
    if (BROWSER === "chromium") {
      const cdp = await page.context().newCDPSession(page);
      const pinch = (type, spread) => cdp.send("Input.dispatchTouchEvent", {
        type, touchPoints: spread ? [{x: 180 - spread, y: 410, id: 0}, {x: 180 + spread, y: 410, id: 1}] : [],
      });
      const start = parseInt(await scale.textContent());
      await pinch("touchStart", 40);
      await pinch("touchMove", 100);
      await pinch("touchEnd");
      assert.ok(parseInt(await scale.textContent()) > start);
      await cdp.detach();
    }
    await button("원본 크기");
    assert.equal(await scale.textContent(), "100%");
    await image.locator(".tab-close").tap();
    await page.locator("#sidebar-toggle").tap();
    await page.locator(".open-files").tap();
    await page.locator(".sftp-name.image-file").tap();
    await page.locator(".sftp-preview").tap();
    await ready(1600);
    assert.deepEqual(errors, []);
    return;
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y, {steps: 5});
  await page.mouse.up();
  assert.equal(await image.count(), 0);
  await page.mouse.click(x, y);
  await ready(1600);
  assert.equal(await page.evaluate(() => location.hash), "");
  assert.equal(await image.locator(".tab-name").textContent(), name);
  assert.ok(await page.locator(".pane-search-btn").isHidden());
  assert.ok(!await page.evaluate(() => inputs.some(s => /\x1b\[<0;/.test(s))));
  assert.deepEqual(await canvas.evaluate(el => [...el.getContext("2d").getImageData(800, 360, 1, 1).data]),
    [117, 218, 196, 255]);
  assert.ok((await canvas.boundingBox()).width < 1600);
  await button("원본 크기");
  assert.equal((await canvas.boundingBox()).width, 1600);
  await button("확대");
  assert.equal(await scale.textContent(), "125%");
  const scroll = () => viewer.locator(".image-stage").evaluate(el => el.scrollLeft);
  const before = await scroll();
  await page.mouse.move(700, 400);
  await page.mouse.down();
  await page.mouse.move(600, 400, { steps: 5 });
  await page.mouse.up();
  assert.ok(await scroll() > before);
  await canvas.hover();
  await viewer.locator(".image-stage").evaluate(el => {
    el.addEventListener("wheel", () => { window.wheelReceived = true; }, {once: true});
  });
  await page.mouse.wheel(120, 0);
  await page.waitForFunction(() => window.wheelReceived);
  assert.equal(await scale.textContent(), "125%");
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => document.querySelector(".image-scale").textContent === "106%");
  await button("화면 맞춤");
  const download = page.waitForEvent("download");
  await button("다운로드");
  const saved = await download;
  // Firefox는 다운로드 이름을 제안할 때 좁은 공백을 일반 공백으로 바꾼다.
  assert.equal(saved.suggestedFilename().normalize("NFC"), BROWSER === "firefox" ? name.replace("\u202f", " ") : name);
  assert.deepEqual(fs.readFileSync(await saved.path()), fs.readFileSync(file));
  await write(1200);
  await button("새로고침");
  await ready(1200);
  await image.locator(".tab-move").click();
  await page.locator('.dock-pad [data-direction="right"]').click();
  await row.waitFor();
  await ready(1200);
  assert.equal(await page.locator(".pane").count(), 2);
  await shot("image-split");
  for (const theme of ["dark", "light", "system"]) {
    await page.locator('#theme-picker [data-theme="' + theme + '"]').click();
    assert.ok(await canvas.isVisible());
    if (theme !== "system") await shot("image-split-" + theme);
  }
  await write(800);
  await page.locator(".term-host.active .xterm-screen").click({position: {x: 12, y: 6}});
  await ready(800);
  assert.equal(await image.count(), 1);
  assert.ok(!await page.evaluate(() => document.activeElement.matches(".xterm textarea")));
  await image.locator(".tab-close").click();
  await shell.locator(".tab-close").click();
  await open("demo");
  await page.locator(".term-host.active .xterm-screen").click({position: {x: 12, y: 6}});
  await ready(800);
  assert.equal(await page.locator(".sftp").count(), 0);
  await shell.locator(".tab-close").click();
  await button("새로고침");
  await viewer.getByText(/원래 연결이 종료/).waitFor();
  assert.ok(await canvas.isVisible());
  await image.locator(".tab-close").click();
  await page.locator(".open-files").click();
  const item = page.locator(".sftp-name.image-file");
  await item.click();
  await page.locator(".sftp-preview").click();
  await ready(800);
  await image.locator(".tab-close").click();
  await item.dblclick();
  await ready(800);
  const files = page.locator(".tab:has(.tab-agent.sftp)");
  const jpeg = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]);
  const formats = {
    "photo.jpg": jpeg,
    "icon.gif": "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
    "lossless.webp": "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==",
    "alpha.webp": "UklGRkAAAABXRUJQVlA4WAoAAAAQAAAAAAAAAAAAQUxQSAIAAAAAAFZQOCAYAAAAMAEAnQEqAQABAAFAJiWkAANwAP79NmgA",
  };
  for (const [filename, data] of Object.entries(formats)) {
    fs.writeFileSync(path.join(TEST_DIR, filename), Buffer.from(data, "base64"));
  }
  await files.click();
  await page.locator(".sftp-tools").getByText("새로고침").click();
  for (const filename of Object.keys(formats)) {
    await files.click();
    await page.locator('.image-file[title="' + filename + '"]').dblclick();
    await bar.getByText(filename).waitFor();
    await canvas.waitFor();
    assert.equal(await canvas.evaluate(el => el.width), filename === "photo.jpg" ? 300 : 1);
    fs.unlinkSync(path.join(TEST_DIR, filename));
  }
  assert.equal(await image.count(), 5);
  await page.locator("#logout-btn").click();
  await page.locator("#login-overlay.visible").waitFor();
  assert.equal(await page.locator(".image-viewer").count(), 0);
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({executablePath: BROWSER_PATH});
  try {
    await check(await browser.newPage({viewport: {width: 1440, height: 900}}), false);
    await check(await browser.newPage({viewport: {width: 375, height: 740}, hasTouch: true}), true);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
