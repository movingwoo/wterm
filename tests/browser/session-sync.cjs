// 목록 소켓만 끊는다. 터미널 소켓은 실제 서버의 재접속·종료 프레임을 받는다.
const assert = require("node:assert/strict");
const { TEST_BASE, TEST_PWD, TEST_DIR, BROWSER = "webkit", BROWSER_PATH } = process.env;
const headers = { Origin: TEST_BASE };

async function pauseUpdates(page) {
  await page.evaluate(() => {
    window.paused = true;
    window.statusSocket.close(3999);
  });
  await page.locator("#sync-status").filter({hasText: "동기화 중단"}).waitFor();
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({executablePath: BROWSER_PATH});
  try {
    const page = await browser.newPage();
    const peer = await browser.newPage();
    const errors = [];
    for (const p of [page, peer]) {
      p.setDefaultTimeout(10000);
      p.on("pageerror", error => errors.push(error.message));
      const login = await p.request.post(TEST_BASE + "/api/login", {headers, data: {password: TEST_PWD}});
      assert.equal(login.status(), 200);
    }
    const saved = await page.request.post(TEST_BASE + "/api/connections", {
      headers, data: {name: "세션 검사", method: "shell", path: TEST_DIR},
    });
    const { id } = await saved.json();
    const address = new RegExp("^#" + id + "/shell/[a-f0-9]{32}$");
    await page.addInitScript(() => {
      window.terminals = [];
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          if (this.url.endsWith("/api/projects/ws")) {
            window.statusSocket = this;
            // 재연결한 상태 소켓에서도 검사 중에는 스냅샷을 전달하지 않는다.
            this.addEventListener("message", e => { if (window.paused) e.stopImmediatePropagation(); });
          } else {
            window.terminals.push(this);
            this.addEventListener("close", e => { this.code = e.code; });
          }
        }
      };
    });
    const open = () => page.locator(".connection-open").click();
    const screen = page.locator(".term-host.active .xterm-rows");
    const command = async line => {
      await page.keyboard.insertText(line);
      await page.keyboard.press("Enter");
    };
    await page.goto(TEST_BASE);
    await page.locator(".connection-open").waitFor();
    await pauseUpdates(page);
    await open();
    await page.waitForURL(url => address.test(url.hash));
    const primary = page.url();
    await peer.goto(primary);
    await page.locator(".tab-dot.disconnected").waitFor();
    assert.equal(await page.evaluate(() => terminals[0].code), 4000);
    await open();
    await screen.filter({hasText: "재접속했습니다"}).waitFor();
    assert.equal(page.url(), primary);
    assert.equal(await page.locator(".tab").count(), 1);
    await open();
    assert.equal(await page.evaluate(() => terminals.length), 2);
    await command("printf 'TAKEOVER-%s' OK");
    await screen.filter({hasText: "TAKEOVER-OK"}).waitFor();
    console.log(BROWSER, "one tab and one current socket after takeover with stale status OK");

    for (const code of [1000, 4409, 4408]) {
      // 새 스냅샷에 현재 UUID가 보이는 상태에서 동기화를 멈춘다.
      await page.reload();
      await page.locator(".connection-dot.live").waitFor();
      await screen.filter({hasText: "재접속했습니다"}).waitFor();
      const old = page.url();
      await pauseUpdates(page);
      await command("printf 'HISTORY-%s' " + code);
      await screen.filter({hasText: "HISTORY-" + code}).waitFor();
      if (code === 1000) await command("exit");
      if (code === 4409) {
        const end = TEST_BASE + "/api/session/end?project=" + id + "&session=" + old.split("/").at(-1);
        assert.equal((await (await peer.request.post(end, {headers})).json()).ended, true);
      }
      await page.locator(".tab-dot.disconnected").waitFor();
      assert.equal(await page.evaluate(() => terminals[0].code), code);
      if (code === 4409) await page.locator(".tab-close").click();
      await open();
      assert.equal(await page.evaluate(() => new URL(terminals.at(-1).url).searchParams.has("session")), false);
      await page.waitForURL(url => address.test(url.hash) && url.href !== old);
      await screen.filter({hasText: "세션을 시작합니다"}).waitFor();
      if (code !== 4409) {
        assert.equal(await page.locator(".tab").count(), 2);
        await page.locator(".tab").filter({hasText: "#1 종료"}).click();
        await screen.filter({hasText: "HISTORY-" + code}).waitFor();
        await open();
      }
      console.log(BROWSER, code, "fresh default shell with stale status OK");
    }
    await command("exit");
    await page.locator(".tab.active .tab-dot.disconnected").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
