// 두 브라우저 컨텍스트와 실제 loopback OpenSSH. check.py에서만 임시 인증 정보를 받는다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { TEST_BASE, TEST_PWD, TEST_DIR, BROWSER = "webkit", BROWSER_PATH, SHOTS } = process.env;
const errors = [];
const screenshot = (page, name) => SHOTS && page.screenshot({
  path: path.join(SHOTS, name + "-" + BROWSER + ".png"), animations: "disabled",
});
const dialog = page => page.locator("#connection-editor");
const field = (page, name) => dialog(page).locator('[name="' + name + '"]');
const row = (page, label) => page.locator(".connection-row").filter({hasText: label});
const action = (page, name) => dialog(page).getByRole("button", {name, exact: true}).click();
const open = (page, label) => row(page, label).locator(".connection-open").click();
const more = (page, label) => row(page, label).locator(".connection-more").click();

const acceptDialog = message => message.accept();

async function login(page) {
  page.setDefaultTimeout(7000);
  page.on("pageerror", error => { errors.push(error.message); console.log(error.stack); });
  page.on("dialog", acceptDialog);
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class extends WebSocket {
      constructor(...args) { super(...args); window.sockets.push(this); }
    };
  });
  await page.goto(TEST_BASE);
  await page.locator("#login-password").fill(TEST_PWD);
  await page.keyboard.press("Enter");
  await page.locator(".project").first().waitFor({state: "attached"});
  assert.equal(await page.evaluate(() => window.sockets.filter(s => !s.url.endsWith("/projects/ws")).length), 0);
}
async function save(page) {
  await action(page, "저장");
  await dialog(page).waitFor({state: "hidden"});
}
async function pick(page, method) {
  await dialog(page).locator('input[value="' + method + '"]').check();
}

async function checkFileTabs(pc) {
  const files = row(pc, "서버 파일");
  await files.locator(".connection-new").click();
  const active = pc.locator(".term-host.active");
  await active.locator(".sftp-list").getByText("새 폴더").click();
  await active.locator(".sftp-footer").getByText("빈 폴더입니다.").waitFor();
  await files.getByText("세션 #1", {exact: true}).click();
  await active.locator(".sftp-list").getByText("한글 테스트.txt").waitFor();
  assert.equal(await pc.locator(".term-host.sftp").count(), 2);
  await more(pc, "서버 파일");
  await action(pc, "세션 #2 종료");
  await dialog(pc).waitFor({state: "hidden"});
  assert.equal(await pc.locator(".term-host.sftp").count(), 1);
  await active.getByText("새로고침").click();
  await active.locator(".sftp-list").getByText("사본.txt").waitFor();
}

async function checkShellTabs(pc, mobile, id) {
  const name = "로컬 작업";
  const connection = row(pc, name);
  const screen = pc.locator(".term-host.active .xterm-rows");
  const address = new RegExp("^#" + id + "/shell/[a-f0-9]{32}$");
  const primary = pc.url();
  assert.match(new URL(primary).hash, address);
  const choice = (page, number) => row(page, name).getByText("세션 #" + number, {exact: true});
  await pc.locator(".pane-split-btn").click();
  await pc.getByRole("button", {name: "오른쪽 분할"}).click();
  await connection.locator(".connection-new").click();
  await pc.waitForURL(url => address.test(url.hash) && url.href !== primary);
  const secondary = pc.url();
  await choice(pc, 2).waitFor();
  assert.equal(await choice(pc, 2).getAttribute("aria-label"), name + " 세션 #2 보기");
  assert.equal(await choice(pc, 2).getAttribute("aria-current"), "true");
  const second = pc.locator(".pane").last().locator(".xterm-rows");
  await second.filter({hasText: /[$%#] /}).waitFor();
  await pc.keyboard.insertText('export WT_VALUE=second; echo "CREATED-$WT_VALUE"');
  await pc.keyboard.press("Enter");
  await second.filter({hasText: "CREATED-second"}).waitFor();
  await open(pc, name);
  assert.equal(pc.url(), secondary);
  assert.equal(await pc.locator(".tab").count(), 2);
  assert.equal(await pc.locator(".connection-row").count(), 1);
  assert.equal(await pc.evaluate(() => window.sockets.filter(s => s.url.includes("/ws/")).length), 2);
  for (const theme of ["light", "system", "dark"]) {
    await pc.locator('button[data-theme="' + theme + '"]').click();
    assert.ok(await pc.locator("#sidebar").evaluate(side => side.scrollWidth <= side.clientWidth));
    await screenshot(pc, "shells-" + theme);
  }
  await pc.evaluate(() => window.sockets.find(s => s.url.includes("session=new")).close(3999));
  await second.filter({hasText: "재접속했습니다"}).waitFor();
  assert.equal(await pc.evaluate(() => window.sockets.filter(s => s.url.includes("session=new")).length), 1);
  assert.equal(await pc.evaluate(() => new URL(window.sockets.at(-1).url).searchParams.get("session")),
    secondary.split("/").at(-1));
  await pc.reload();
  await screen.filter({hasText: "CREATED-second"}).waitFor();
  assert.equal(await pc.locator(".tab").count(), 1);
  await pc.locator(".tab-close").click();
  assert.equal(await choice(pc, 2).getAttribute("title"), name + " 세션 #2 재접속");
  await choice(pc, 2).click();
  await screen.filter({hasText: "CREATED-second"}).waitFor();
  assert.equal(pc.url(), secondary);
  await choice(pc, 1).click();
  await screen.filter({hasText: "RESTORED-shell"}).waitFor();
  assert.equal(pc.url(), primary);

  await row(mobile, name).locator(".connection-new").click();
  await mobile.waitForURL(url => address.test(url.hash));
  const third = mobile.url();
  assert.equal(new Set([primary, secondary, third]).size, 3);
  await mobile.locator(".xterm-rows").filter({hasText: /[$%#] /}).waitFor();
  assert.equal(await mobile.locator("#sidebar").getAttribute("inert"), "");
  // 마지막 행은 키 바 위에, 마지막 열은 xterm 스크롤바 왼쪽에 있어야 한다.
  const screenBox = await mobile.locator(".term-host.active .xterm-screen").boundingBox();
  const scrollBar = await mobile.locator(".term-host.active .scrollbar.vertical").boundingBox();
  const keyBar = await mobile.locator("#key-bar").boundingBox();
  assert.ok(screenBox.y + screenBox.height <= keyBar.y);
  assert.ok(screenBox.x + screenBox.width <= scrollBar.x);
  await mobile.locator("#sidebar-toggle").click();
  await choice(mobile, 3).waitFor();
  assert.equal(await choice(mobile, 3).getAttribute("aria-current"), "true");
  await screenshot(mobile, "shells-mobile");
  assert.ok(await mobile.locator("#sidebar").evaluate(side => side.scrollWidth <= side.clientWidth));
  // 모바일에서 이미 연 메뉴의 종료 대상은 화면 번호를 재사용해도 바뀌지 않는다.
  await more(mobile, name);
  await more(pc, name);
  await action(pc, "세션 #2 종료");
  await choice(pc, 2).waitFor({state: "detached"});
  await open(pc, name);
  await pc.keyboard.insertText('echo "ALIVE-$WT_VALUE"');
  await pc.keyboard.press("Enter");
  await screen.filter({hasText: "ALIVE-shell"}).waitFor();
  await connection.locator(".connection-new").click();
  await pc.waitForURL(url => address.test(url.hash) && url.href !== primary);
  const replacement = pc.url();
  assert.equal(new Set([primary, secondary, third, replacement]).size, 4);
  await screen.filter({hasText: /[$%#] /}).waitFor();
  await choice(pc, 2).waitFor();
  assert.deepEqual(await connection.locator(".connection-sessions button").allTextContents(),
    ["세션 #1", "세션 #2", "세션 #3"]);
  assert.equal(await pc.locator(".tab.active .tab-agent").textContent(), "로컬 셸 #2");
  await pc.getByText("로컬 셸 #2 종료", {exact: true}).waitFor();
  assert.equal(mobile.url(), third);
  const stale = mobile.waitForRequest(req => req.url().includes("/api/session/end?"));
  await action(mobile, "세션 #2 종료");
  assert.equal(new URL((await stale).url()).searchParams.get("session"), secondary.split("/").at(-1));
  await dialog(mobile).waitFor({state: "hidden"});
  assert.equal(await choice(mobile, 3).getAttribute("aria-current"), "true");
  await more(pc, name);
  await action(pc, "세션 #3 종료");
  await mobile.locator(".tab-dot.disconnected").waitFor();
  for (const oldURL of [secondary, TEST_BASE + "/#" + id + "/shell/2"]) {
    await mobile.goto(oldURL);
    await mobile.reload();
    await row(mobile, name).locator(".connection-dot.live").waitFor({state: "attached"});
    assert.equal(await mobile.locator(".tab").count(), 0);
    assert.equal(await mobile.evaluate(() => window.sockets.filter(s => s.url.includes("/ws/")).length), 0);
  }
  await choice(pc, 2).click();
  assert.equal(pc.url(), replacement);
  await pc.keyboard.insertText("printf 'REUSED-%s' OK");
  await pc.keyboard.press("Enter");
  await screen.filter({hasText: "REUSED-OK"}).waitFor();
  await more(pc, name);
  await action(pc, "세션 #2 종료");
  await choice(pc, 2).waitFor({state: "detached"});
  console.log("independent tabs, ID reconnect, reusable labels, stale URLs and targeted end OK");
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({ executablePath: BROWSER_PATH });
  const pc = await browser.newPage({viewport: {width: 1472, height: 848}, colorScheme: "dark"});
  const mobile = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true, colorScheme: "light"});
  try {
    await login(pc);
    await login(mobile);
    await pc.locator("#add-connection").click();
    assert.deepEqual(await field(pc, "method").evaluateAll(inputs => inputs.map(i => i.value)),
      ["ssh", "sftp", "shell"]);
    assert.equal(await field(pc, "start").count(), 0);
    assert.equal(await field(pc, "auth").inputValue(), "auto");
    assert.equal(await field(pc, "identity").isVisible(), false);
    await field(pc, "auth").selectOption("key");
    assert.equal(await field(pc, "identity").isVisible(), true);
    await field(pc, "auth").selectOption("auto");
    await field(pc, "label").fill("개발 터미널");
    await field(pc, "serverName").fill("개발 서버");
    await field(pc, "host").fill("wt-probe");
    await screenshot(pc, "editor");
    await field(pc, "path").fill(TEST_DIR);
    await save(pc);
    await row(mobile, "개발 터미널").waitFor();
    await more(pc, "개발 터미널");
    await action(pc, "복제");
    await pick(pc, "sftp");
    assert.equal(await field(pc, "path").inputValue(), TEST_DIR);
    assert.equal(await field(pc, "serverName").isVisible(), false);
    await field(pc, "label").fill("개발 파일");
    await save(pc);
    await row(mobile, "개발 파일").waitFor();
    assert.equal(await mobile.locator(".connection-row").count(), 2);
    const grip = row(pc, "개발 파일").locator(".connection-grip");
    const from = await grip.boundingBox();
    const to = await row(pc, "개발 터미널").boundingBox();
    const dragUp = async () => {
      await pc.mouse.move(from.x + 10, from.y + 15);
      await pc.mouse.down();
      await pc.mouse.move(from.x + 10, to.y + 8, {steps: 5});
      await pc.locator(".drop-before").waitFor();
    };
    await dragUp();
    await pc.keyboard.press("Escape");
    await pc.mouse.up();
    assert.equal(await pc.locator(".connection-row strong").first().textContent(), "개발 터미널");
    await dragUp();
    await pc.mouse.up();
    const first = (page, name) => page.locator(".connection-row").first().filter({hasText: name}).waitFor();
    await first(pc, "개발 파일");
    await first(mobile, "개발 파일");
    await grip.press("ArrowDown");
    await first(pc, "개발 터미널");
    await first(mobile, "개발 터미널");
    assert.ok(await grip.evaluate(item => document.activeElement === item));
    if (BROWSER === "chromium") {
      const cdp = await mobile.context().newCDPSession(mobile);
      const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", {type, touchPoints});
      const handle = await row(mobile, "개발 터미널").locator(".connection-grip").boundingBox();
      const x = handle.x + 10;
      await touch("touchStart", {x, y: handle.y + 15});
      await touch("touchMove", {x, y: handle.y + 110});
      await touch("touchEnd");
      await first(pc, "개발 파일");
      await first(mobile, "개발 파일");
      await cdp.detach();
    }
    assert.equal(await pc.locator(".project").first().isVisible(), false);
    assert.equal(await pc.evaluate(() => window.sockets.filter(s => !s.url.endsWith("/projects/ws")).length), 0);
    await screenshot(mobile, "saved-mobile");
    console.log("shared server, duplicate, drag reorder, keyboard and desktop/mobile push OK");
    await open(pc, "개발 터미널");
    await pc.locator(".xterm-rows").filter({hasText: /[$%#] /}).waitFor();
    await pc.keyboard.insertText("printf 'W-Term' > '한글 테스트.txt' && printf 'READY-%s' SSH");
    await pc.keyboard.press("Enter");
    await pc.locator(".xterm-rows").filter({hasText: "READY-SSH"}).waitFor();
    await pc.locator(".pane-split-btn").click();
    await pc.getByRole("button", {name: "오른쪽 분할"}).click();
    await open(pc, "개발 파일");
    await pc.locator(".sftp-list").getByText("한글 테스트.txt").waitFor();
    await open(pc, "개발 터미널");
    await open(pc, "개발 파일");
    assert.equal(await pc.locator(".tab").count(), 2);
    assert.equal(await pc.locator(".pane").count(), 2);
    assert.equal(await pc.evaluate(() => window.sockets.filter(s => !s.url.endsWith("/projects/ws")).length), 2);
    assert.equal(await pc.locator(".connection-dot.live").count(), 2);
    await screenshot(pc, "saved-split");
    const download = pc.waitForEvent("download");
    await pc.locator(".sftp-list").getByText("한글 테스트.txt").click();
    await pc.getByRole("button", { name: "다운로드 (1)" }).click();
    const copy = path.join(path.dirname(TEST_DIR), "사본.txt");
    await (await download).saveAs(copy);
    await pc.locator(".sftp input[type=file]").setInputFiles(copy);
    await pc.locator(".sftp-footer").filter({hasText: "업로드 완료"}).waitFor();
    assert.equal(fs.readFileSync(path.join(TEST_DIR, "사본.txt"), "utf8"), "W-Term");
    for (const theme of ["light", "system", "dark"]) {
      await pc.locator('button[data-theme="' + theme + '"]').click();
      assert.ok(await pc.locator("#sidebar").evaluate(side => side.scrollWidth <= side.clientWidth));
    }
    await pc.locator(".pane-merge-btn").first().click();
    assert.equal(await pc.locator(".pane").count(), 1);
    await open(pc, "개발 파일");
    const hash = pc.url();
    await more(pc, "개발 파일");
    assert.equal(await dialog(pc).getByRole("button", { name: "삭제" }).isDisabled(), true);
    await action(pc, "편집");
    await field(pc, "label").fill("서버 파일");
    await save(pc);
    await pc.locator(".tab-name").filter({hasText: "서버 파일"}).waitFor();
    assert.equal(pc.url(), hash);
    assert.equal(await pc.evaluate(() => window.sockets.filter(s => !s.url.endsWith("/projects/ws")).length), 2);
    await row(mobile, "서버 파일").waitFor();
    await checkFileTabs(pc);
    await mobile.locator("#manage-servers").click();
    await action(mobile, "삭제");
    await mobile.locator("#editor-error").filter({hasText: /참조/}).waitFor();
    await action(mobile, "편집");
    await field(mobile, "serverName").fill("공유 서버");
    await save(mobile);
    await open(mobile, "서버 파일");
    await mobile.locator(".sftp-list").getByText("한글 테스트.txt").waitFor();
    await mobile.locator(".sftp-list").getByText("새 폴더").click();
    await mobile.locator(".sftp-footer").getByText("빈 폴더입니다.").waitFor();
    assert.equal(await mobile.locator("#sidebar").getAttribute("inert"), "");
    assert.equal(await mobile.locator(".pane-split-btn").isVisible(), false);
    await mobile.locator(".tab-close").click();
    console.log("single socket, split SSH/SFTP, rename, live guard, mobile drawer OK");
    await pc.evaluate(() => window.sockets.find(s => s.url.endsWith("/projects/ws") && s.readyState === 1).close(3999));
    await pc.locator("#sync-status").filter({hasText: /동기화 중단/}).waitFor();
    assert.equal(await pc.locator(".connection-row").count(), 2);
    await pc.locator("#sync-status").waitFor({state: "hidden"});
    await more(pc, "서버 파일");
    await action(pc, "세션 종료");
    await pc.locator(".term-host.sftp").first().waitFor({state: "detached"});
    await row(pc, "서버 파일").locator(".connection-dot.live").waitFor({ state: "detached" });
    await more(pc, "서버 파일");
    await action(pc, "삭제");
    await row(pc, "서버 파일").waitFor({state: "detached"});
    await more(pc, "개발 터미널");
    await action(pc, "세션 종료");
    await row(pc, "개발 터미널").locator(".connection-dot.live").waitFor({ state: "detached" });
    await more(pc, "개발 터미널");
    await action(pc, "삭제");
    await row(pc, "개발 터미널").waitFor({state: "detached"});
    await pc.locator("#manage-servers").click();
    await action(pc, "삭제");
    await dialog(pc).waitFor({state: "hidden"});
    const legacy = pc.locator(".project").filter({hasText: "local"});
    await legacy.getByRole("button", {name: "로컬 셸 열기"}).click();
    const screen = pc.locator(".term-host.active .xterm-rows");
    await screen.filter({hasText: /[$%#] /}).waitFor();
    await pc.keyboard.insertText("printf 'LEGACY-%s' OK");
    await pc.keyboard.press("Enter");
    await screen.filter({hasText: "LEGACY-OK"}).waitFor();
    await legacy.getByRole("button", {name: "로컬 셸 보기"}).click();
    assert.equal(await pc.locator(".tab").count(), 1);
    for (const theme of ["system", "light", "dark"]) {
      await pc.locator('button[data-theme="' + theme + '"]').click();
      assert.ok(await pc.locator("#sidebar").evaluate(side => side.scrollWidth <= side.clientWidth));
      await screenshot(pc, "legacy-" + theme);
    }
    await pc.locator(".tab-close").click();
    await legacy.getByRole("button", {name: "로컬 셸 재접속"}).click();
    await screen.filter({hasText: "LEGACY-OK"}).waitFor();
    pc.off("dialog", acceptDialog);
    pc.once("dialog", message => message.dismiss());
    await legacy.getByRole("button", {name: "종료"}).click();
    pc.on("dialog", acceptDialog);
    await legacy.getByRole("button", {name: "로컬 셸 보기"}).click();
    await pc.keyboard.insertText("printf 'STILL-%s' ALIVE");
    await pc.keyboard.press("Enter");
    await screen.filter({hasText: "STILL-ALIVE"}).waitFor();
    await legacy.getByRole("button", {name: "종료"}).click();
    await legacy.getByRole("button", {name: "로컬 셸 열기"}).waitFor();
    await pc.locator(".tab-close").click();
    console.log("legacy shell view, detach, replay, cancelled and confirmed end OK");
    await mobile.locator("#sidebar-toggle").click();
    await mobile.locator("#add-connection").click();
    await pick(mobile, "shell");
    assert.equal(await field(mobile, "server").isVisible(), false);
    assert.equal(await field(mobile, "host").isVisible(), false);
    assert.equal(await field(mobile, "path").isVisible(), true);
    await field(mobile, "label").fill("로컬 작업");
    await field(mobile, "path").fill(TEST_DIR);
    await screenshot(mobile, "local-editor");
    await save(mobile);
    await open(pc, "로컬 작업");
    await screen.filter({hasText: /[$%#] /}).waitFor();
    await pc.keyboard.insertText("export WT_VALUE=shell; printf 'READY-%s' LOCAL");
    await pc.keyboard.press("Enter");
    await screen.filter({hasText: "READY-LOCAL"}).waitFor();
    const id = new URL(pc.url()).hash.slice(1).split("/")[0];
    assert.match(id, /^[a-f0-9]{32}$/);
    const url = "/ws/" + id;
    await open(pc, "로컬 작업");
    assert.equal(await pc.evaluate(url => window.sockets.filter(s => s.url.includes(url)).length, url), 1);
    await pc.evaluate(url => window.sockets.find(s => s.url.includes(url)).close(3999), url);
    await pc.waitForFunction(url => window.sockets.filter(s => s.url.includes(url)).length === 2, url);
    await screen.filter({hasText: "재접속했습니다"}).waitFor();
    await pc.reload();
    await screen.filter({hasText: "READY-LOCAL"}).waitFor();
    await pc.keyboard.insertText('echo "RESTORED-$WT_VALUE"');
    await pc.keyboard.press("Enter");
    await screen.filter({hasText: "RESTORED-shell"}).waitFor();
    await checkShellTabs(pc, mobile, id);
    // 실행 중인 셸의 ID라도 예전 대화 링크로는 연결을 가져오지 않는다.
    await mobile.goto(TEST_BASE + "/#" + id + "/codex");
    await mobile.reload();
    await row(mobile, "로컬 작업").locator(".connection-dot.live").waitFor({state: "attached"});
    assert.equal(await mobile.locator(".tab").count(), 0);
    assert.equal(await mobile.evaluate(() => window.sockets.filter(s => s.url.includes("/ws/")).length), 0);
    await pc.locator("#add-connection").click();
    await pick(pc, "sftp");
    await field(pc, "host").fill("wt-password");
    await field(pc, "user").fill("tester");
    const auto = "tester@wt-password SFTP";
    assert.equal(await field(pc, "label").getAttribute("placeholder"), auto);
    await save(pc);
    await open(pc, auto);
    const trust = pc.locator(".sftp-trust");
    await trust.waitFor();
    assert.equal(await trust.locator("code").textContent(), process.env.TEST_FINGERPRINT);
    assert.equal(await pc.locator(".sftp-login input").isVisible(), false);
    await screenshot(pc, "fingerprint");
    await trust.getByText("취소").click();
    await pc.locator(".sftp-footer").filter({hasText: "확인을 취소"}).waitFor();
    const retry = pc.locator(".sftp-footer").getByText("다시 연결");
    await retry.click();
    await trust.getByText("승인하고 저장").click();
    await pc.locator(".sftp-login input").fill("test-only");
    await pc.locator(".sftp-login button").click();
    await pc.locator(".sftp-footer").filter({hasText: "인증에 실패"}).waitFor();
    assert.equal(await pc.locator(".sftp-login input").inputValue(), "");
    assert.equal(await pc.locator("#sync-status").isVisible(), false);
    await row(pc, auto).getByText(/접속 실패/).waitFor();
    await retry.click();
    await pc.locator(".sftp-login input").fill("browser-test-password");
    await pc.locator(".sftp-login button").click();
    await pc.locator(".sftp-list").getByText("새 폴더").waitFor();
    assert.equal(await pc.locator(".sftp-login input").inputValue(), "");
    await more(pc, auto);
    await action(pc, "복제");
    await pick(pc, "ssh");
    await field(pc, "label").fill("자동 SSH");
    await save(pc);
    await open(pc, "자동 SSH");
    const terminal = pc.locator(".term-host.active .xterm-rows");
    await terminal.filter({hasText: /password:/i}).waitFor();
    await pc.keyboard.insertText("browser-test-password");
    await pc.keyboard.press("Enter");
    await terminal.filter({hasText: "SHELL-READY"}).waitFor();
    assert.equal((await terminal.innerText()).includes("browser-test-password"), false);
    // 열린 파일 탭을 빌리면 추가 인증이 없다. 파일 탭을 닫은 뒤에는 이미지
    // 소켓에서 한 번만 인증하고 다음 새로고침까지 같은 연결을 사용한다.
    fs.writeFileSync(path.join(TEST_DIR, "preview.png"), Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    const link = terminal.locator(":scope > div").filter({hasText: "Preview"});
    await link.waitFor();
    const box = await link.boundingBox();
    await pc.mouse.click(box.x + 12, box.y + box.height / 2);
    const viewer = pc.locator(".image-viewer.active");
    await viewer.locator("canvas").waitFor();
    await pc.locator(".tab:has(.tab-agent.sftp) .tab-close").click();
    const refresh = viewer.getByText("새로고침");
    await refresh.click();
    const secret = viewer.locator(".sftp-login input");
    await secret.fill("browser-test-password");
    await pc.keyboard.press("Enter");
    await viewer.locator("canvas").waitFor();
    assert.equal(await secret.inputValue(), "");
    await refresh.click();
    await viewer.locator("canvas").waitFor();
    await pc.locator(".tab:has(.tab-agent.image) .tab-close").click();
    await pc.keyboard.press("Enter");
    console.log("SFTP trust cancel, approve and retry, auto auth and SSH password fallback OK");
    assert.deepEqual(errors, []);
    console.log("sync warning/recovery, close, delete, local shell restore, auth error OK");
  } catch (error) {
    await screenshot(pc, "error");
    await screenshot(mobile, "error-mobile");
    throw error;
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error);process.exitCode = 1;});
