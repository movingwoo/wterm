const assert = require("node:assert/strict");
const path = require("node:path");
const { TEST_BASE, TEST_PWD, BROWSER = "webkit", BROWSER_PATH, SHOTS } = process.env;

(async () => {
  const browser = await require("playwright")[BROWSER].launch({ executablePath: BROWSER_PATH });
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true});
    const errors = [];
    const requests = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/updates/check") requests.push(req.method());
    });
    page.setDefaultTimeout(7000);
    await page.goto(TEST_BASE);
    await page.locator("#login-password").fill(TEST_PWD);
    await page.keyboard.press("Enter");
    const button = page.locator("#version-btn");
    const dialog = page.locator("#updates");
    await button.filter({hasText: /^v\d+\./}).click();
    await dialog.getByText(/아직 업데이트/).waitFor();
    assert.deepEqual(requests, []);
    await dialog.locator(".check").click();
    await dialog.getByText(/v999.0.0 업데이트 가능/).waitFor();
    assert.equal(await button.textContent(), "새 버전");
    assert.deepEqual(requests, ["POST"]);
    if (SHOTS) await page.screenshot({path: path.join(SHOTS, "updates-" + BROWSER + ".png")});
    await dialog.getByRole("checkbox").check();
    await dialog.getByText(/v999.0.0 업데이트 가능/).waitFor();
    await dialog.locator(".dismiss").click();
    await page.reload();
    await button.filter({hasText: "새 버전"}).waitFor();
    assert.deepEqual(requests, ["POST", "POST", "POST"]);
    await page.locator(".project").filter({hasText: "local"}).locator(".shell-row button").click();
    await page.locator(".xterm-rows").filter({hasText: /[$%#] /}).waitFor();
    await page.locator("#sidebar-toggle").click();
    await button.click();
    await dialog.getByText(/현재 셸 1개/).waitFor();
    await dialog.getByRole("checkbox").uncheck();
    await page.keyboard.press("Escape");
    await dialog.waitFor({state: "hidden"});
    await page.request.post(TEST_BASE + "/api/session/end?project=local", {headers: {Origin: TEST_BASE}});
    assert.deepEqual(errors, []);
    console.log(BROWSER, "update notice, manual check, opt-in, reload, shell count OK");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
