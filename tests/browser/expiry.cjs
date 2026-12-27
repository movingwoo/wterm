const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { TEST_BASE, TEST_PWD, TEST_DIR, BROWSER = "webkit", BROWSER_PATH } = process.env;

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
    const original = path.join(TEST_DIR, "original");
    fs.writeFileSync(original, "keep");
    fs.writeFileSync(path.join(TEST_DIR, "preview.png"), Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    await page.locator(".open-files").click();
    const closed = (await files).waitForEvent("close");
    await page.locator(".sftp-list").getByText("새 폴더").waitFor();
    await page.locator(".image-file").dblclick();
    await page.locator(".image-viewer canvas").waitFor();
    await page.locator(".tab:has(.tab-agent.sftp)").click();
    await page.locator('.sftp input[type="file"]').setInputFiles(["original", "pending"].map(name => ({
      name, mimeType: "text/plain", buffer: Buffer.from("new"),
    })));
    await page.locator(".sftp-conflict").waitFor();
    await page.locator("#add-connection").click();
    await page.locator("#connection-editor").waitFor();
    await page.locator("#login-overlay.visible").waitFor();
    await closed;
    assert.equal(await page.locator(".image-viewer").count(), 0);
    await page.locator("#connection-editor").waitFor({state: "hidden"});
    await page.locator(".sftp-list tbody tr").first().waitFor({state: "detached"});
    assert.equal(await page.locator(".sftp-queue li").count(), 0);
    assert.ok(await page.locator(".sftp-conflict").isHidden());
    assert.equal(fs.readFileSync(original, "utf8"), "keep");
    assert.ok(!fs.existsSync(path.join(TEST_DIR, "pending")));
    assert.deepEqual(errors, []);
    console.log(BROWSER, "expiry closes file socket and editor, clears listing and stops the queue OK");
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error);process.exitCode = 1;});
