const assert = require("node:assert/strict");
const { TEST_BASE, TEST_PWD, BROWSER = "webkit", BROWSER_PATH } = process.env;

(async () => {
  const browser = await require("playwright")[BROWSER].launch({ executablePath: BROWSER_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(12000);
    await page.goto(TEST_BASE);
    await page.locator("#login-password").fill(TEST_PWD);
    await page.keyboard.press("Enter");
    const files = page.waitForEvent("websocket", socket => socket.url().includes("/api/sftp/ws"));
    await page.locator(".open-files").click();
    const closed = (await files).waitForEvent("close");
    await page.locator(".sftp-list").getByText("새 폴더").waitFor();
    await page.locator("#add-connection").click();
    await page.locator("#connection-editor").waitFor();
    await page.locator("#login-overlay.visible").waitFor();
    await closed;
    await page.locator("#connection-editor").waitFor({state: "hidden"});
    await page.locator(".sftp-list > div").first().waitFor({state: "detached"});
    assert.deepEqual(errors, []);
    console.log(BROWSER, "expiry closes file socket and editor, clears listing OK");
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error);process.exitCode = 1;});
