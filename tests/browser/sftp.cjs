// 임시 OpenSSH 서버에서 실제 디렉터리와 브라우저가 저장한 파일을 비교한다.
const assert = require("node:assert/strict");
const viewport = require("./support/viewport.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { TEST_BASE, TEST_PWD, TEST_DIR, BROWSER = "webkit", BROWSER_PATH, SHOTS } = process.env;
const remote = name => path.join(TEST_DIR, name);
const local = name => path.join(path.dirname(TEST_DIR), name);

async function checkRenameKeyboard(page, list) {
  await list.locator("tbody tr.file .sftp-name").last().click();
  await page.keyboard.press("F2");
  const editor = list.locator(".sftp-rename");
  await editor.fill("작성 중.txt");
  await viewport(page, 411, 330);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const bounds = await list.boundingBox();
  const header = await list.locator("th").first().boundingBox();
  const input = await editor.boundingBox();
  assert.ok(input.y >= header.y + header.height);
  assert.ok(input.y + input.height <= bounds.y + bounds.height,
    `rename bottom ${input.y + input.height}, list bottom ${bounds.y + bounds.height}`);
  assert.ok(await editor.evaluate(el => el === document.activeElement));
  assert.equal(await editor.inputValue(), "작성 중.txt");
  await page.keyboard.press("Escape");
  await editor.waitFor({state: "detached"});
  await viewport(page);
}

async function check(page) {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const shot = name => SHOTS && page.screenshot({
    path: path.join(SHOTS, name + "-" + BROWSER + ".png"), animations: "disabled",
  });
  const long = "report-" + "long-".repeat(24) + "end.log";
  for (let n = 1; n <= 40; n++) fs.writeFileSync(remote("report" + n + ".csv"), "x".repeat(n));
  fs.writeFileSync(remote(long), "log");
  fs.writeFileSync(remote("existing.txt"), "original");
  fs.mkdirSync(remote("nonempty"));
  fs.writeFileSync(remote("nonempty/child"), "keep");
  await page.addInitScript(() => {
    window.transfers = [];
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url);
        if (url.includes("/api/sftp/ws")) transfers.push(this);
      }
    };
  });
  await page.goto(TEST_BASE);
  await page.locator("#login-password").fill(TEST_PWD);
  await page.keyboard.press("Enter");
  await page.locator(".project").filter({hasText: "local"}).locator(".shell-row button").first().click();
  await page.locator(".xterm-rows").filter({hasText: /[$%#] /}).waitFor();
  await page.locator(".pane-split-btn").click();
  const right = page.getByRole("button", {name: "오른쪽 분할"});
  if (await right.isVisible()) await right.click();
  await page.locator(".open-files").click();
  const list = page.locator(".sftp-list");
  const nameOf = name => list.locator('.sftp-name[title="' + name + '"]');
  const box = name => list.getByLabel(name + " 선택", {exact: true});
  const dialog = page.locator(".sftp-dialog");
  const tools = page.locator(".sftp-tools");
  const footer = page.locator(".sftp-footer");
  const menu = page.locator(".sftp-menu");
  const queue = page.locator(".sftp-queue");
  const ready = () => page.locator('.term-host.sftp[aria-busy="false"]').waitFor();
  const button = (area, name) => area.getByRole("button", {name, exact: true}).click();
  const action = async name => {
    await button(tools, "파일 작업");
    await button(menu, name);
  };
  const sort = column => list.locator('th[data-sort="' + column + '"] button').click();
  await nameOf("report1.csv").waitFor();
  assert.equal(await page.locator(".pane").count(), 2);
  const count = await list.evaluate(el => {
    const bottom = el.getBoundingClientRect().bottom;
    return [...el.querySelectorAll("tbody tr")].filter(row => row.getBoundingClientRect().bottom <= bottom).length;
  });
  assert.ok(count >= 26, count + " rows");
  assert.equal((await list.locator("tbody tr").first().boundingBox()).height, 26);
  assert.equal(await nameOf(long).locator(".extension").textContent(), ".log");
  await sort("size");
  await sort("size");
  assert.equal(await list.locator("tbody tr").first().getAttribute("class"), "folder");
  assert.equal(await list.locator(".file .sftp-name").first().textContent(), "report40.csv");
  await sort("mtime");
  assert.equal(await list.locator('[data-sort="mtime"]').getAttribute("aria-sort"), "ascending");
  await sort("name");
  await nameOf("report1.csv").click();
  await tools.locator(".sftp-save").focus();
  await page.keyboard.press("Delete");
  assert.ok(await dialog.isHidden());
  await nameOf("report3.csv").click({modifiers: ["ControlOrMeta"]});
  assert.match(await footer.textContent(), /선택 2개 · 4 B/);
  await nameOf("report6.csv").click({modifiers: ["Shift"]});
  assert.match(await footer.textContent(), /선택 4개 · 18 B/);
  await shot("files-split");
  await page.keyboard.press("ControlOrMeta+a");
  assert.ok(await list.getByLabel("전체 선택").isChecked());
  assert.equal(await tools.locator(".sftp-save").textContent(), "다운로드 (42)");
  await nameOf("새 폴더").click();
  await footer.getByText("빈 폴더입니다.").waitFor();
  await button(tools, "상위 폴더");
  await nameOf("report1.csv").waitFor();
  assert.equal(await list.locator(".chosen").count(), 0);
  const location = tools.getByLabel("원격 폴더 경로");
  const go = async value => {
    await location.fill(value);
    await location.press("Enter");
    await ready();
  };
  await box("report1.csv").click();
  await location.fill("nonempty");
  await location.press("Escape");
  assert.equal(await location.inputValue(), TEST_DIR);
  await go("missing/folder");
  assert.equal(await location.inputValue(), TEST_DIR);
  assert.ok(await box("report1.csv").isChecked());
  await go("nonempty/../새 폴더");
  await footer.getByText("빈 폴더입니다.").waitFor();
  assert.equal((await location.inputValue()).normalize(), remote("새 폴더").normalize());
  await go(TEST_DIR);
  assert.ok(!await box("report1.csv").isChecked());
  console.log("typed SFTP paths, cancel, failed navigation and selection OK");
  await page.setViewportSize({width: 1920, height: 900});
  await list.getByText("소유자", {exact: true}).waitFor();
  await nameOf(long).click({button: "right"});
  await button(menu, "속성");
  assert.ok((await dialog.textContent()).includes(long));
  const mode = dialog.locator(".sftp-octal input");
  await mode.fill("600");
  await dialog.getByLabel("그룹 읽기").check();
  assert.equal(await mode.inputValue(), "640");
  await shot("files-properties");
  await button(dialog, "적용");
  await ready();
  assert.equal(fs.statSync(remote(long)).mode & 0o777, 0o640);
  await page.setViewportSize({width: 1440, height: 900});
  console.log(count, "complete rows, selection, sort, navigation, context menu and chmod OK");

  await action("새 폴더");
  const field = dialog.getByLabel("폴더 이름");
  await field.fill("../outside");
  await button(dialog, "만들기");
  assert.ok(await field.isVisible());
  await field.fill("new folder");
  await field.press("Enter");
  await nameOf("new folder").waitFor();
  await nameOf("report36.csv").click();
  const scroll = () => list.evaluate(el => el.scrollTop);
  const before = await scroll();
  assert.ok(before > 0);
  assert.ok(Math.abs((await list.locator("th").first().boundingBox()).y - (await list.boundingBox()).y) < 1);
  await page.keyboard.press("F2");
  const editor = list.locator(".sftp-rename");
  await editor.fill("cancel.txt");
  await editor.press("Escape");
  assert.ok(await nameOf("report36.csv").isVisible());
  await action("이름 변경");
  await editor.fill("existing.txt");
  await editor.press("Enter");
  await list.locator(".failed").waitFor();
  assert.equal(fs.readFileSync(remote("existing.txt"), "utf8"), "original");
  assert.equal(await scroll(), before);
  await nameOf("report36.csv").click();
  await page.keyboard.press("F2");
  await editor.fill("renamed.txt");
  await editor.press("Enter");
  await nameOf("renamed.txt").waitFor();
  assert.equal(await scroll(), before);
  await nameOf("renamed.txt").click();
  await box("new folder").click();
  await box("nonempty").click();
  await list.focus();
  await page.keyboard.press("Delete");
  assert.match(await dialog.textContent(), /항목 3개/);
  assert.equal(await dialog.locator(".sftp-location").textContent(), TEST_DIR);
  assert.deepEqual((await dialog.locator("li").allTextContents()).sort(), ["new folder/", "nonempty/", "renamed.txt"]);
  await button(dialog, "취소");
  assert.ok(fs.existsSync(remote("renamed.txt")));
  await action("삭제");
  await button(dialog, "삭제");
  await list.locator(".failed .sftp-issue").waitFor();
  assert.ok(!fs.existsSync(remote("new folder")) && !fs.existsSync(remote("renamed.txt")));
  assert.equal(fs.readFileSync(remote("nonempty/child"), "utf8"), "keep");
  console.log("sticky header, scroll, collision, rename, validated mkdir and partial delete OK");

  await checkTransfers({page, list, tools, footer, queue, button, ready, shot, nameOf, box});
  assert.deepEqual(errors, []);
  const result = await page.request.post(TEST_BASE + "/api/session/end?project=local", {headers: {Origin: TEST_BASE}});
  assert.equal(result.status(), 200);
}

async function checkTransfers({page, list, tools, footer, queue, button, ready, shot, nameOf, box}) {
  const picker = tools.locator('input[type="file"]');
  const upload = names => picker.setInputFiles(names.map(local));
  const conflict = page.locator(".sftp-conflict");
  const read = name => fs.readFileSync(remote(name), "utf8");
  const names = ["가나다 공백.txt", "empty.bin", "large.bin"];
  const contents = ["한글\n다음 줄", "", Buffer.alloc(17 * 1024 * 1024, 99)];
  names.forEach((name, i) => fs.writeFileSync(local(name), contents[i]));
  fs.writeFileSync(local("existing.txt"), "approved");
  fs.writeFileSync(local("nonempty"), "retry");
  await upload([names[0], "existing.txt", "nonempty", names[1], names[2]]);
  await button(conflict, "건너뛰기");
  await queue.locator("li.failed").waitFor({timeout: 30000});
  await ready();
  assert.match(await footer.textContent(), /완료 3개/);
  assert.equal(read("existing.txt"), "original");
  for (const name of names) assert.ok(fs.readFileSync(remote(name)).equals(fs.readFileSync(local(name))));
  fs.renameSync(remote("nonempty"), remote("protected"));
  await button(queue, "실패만 재시도");
  await ready();
  assert.equal(read("nonempty"), "retry");
  assert.equal(read("protected/child"), "keep");
  assert.equal(await queue.locator("li.failed").count(), 0);
  assert.equal(await queue.getByText("건너뜀").count(), 1);
  await upload(["existing.txt"]);
  await button(conflict, "덮어쓰기");
  await ready();
  assert.equal(read("existing.txt"), "approved");
  console.log("multiple uploads, 17 MiB, Korean, empty file, skip, retry and overwrite OK");

  const downloads = [];
  page.on("download", download => downloads.push(download));
  await nameOf(names[0]).click();
  await box(names[1]).click();
  await box(names[2]).click();
  await button(tools, "다운로드 (3)");
  await footer.getByText(/전달 완료 3개/).waitFor({timeout: 30000});
  await button(footer, "전송 목록");
  await shot("files-queue");
  await button(queue, names[0] + " 받기");
  await ready();
  await assertDownloads([...names, names[0]]);

  async function assertDownloads(expected) {
    const deadline = Date.now() + 5000;
    while (downloads.length < expected.length && Date.now() < deadline) await page.waitForTimeout(50);
    const received = downloads.splice(0);
    const names = received.map(download => download.suggestedFilename().normalize());
    assert.deepEqual(names.slice().sort(), expected.slice().sort());
    for (const [i, download] of received.entries()) {
      const output = local("saved-" + i);
      await download.saveAs(output);
      assert.ok(fs.readFileSync(output).equals(fs.readFileSync(remote(names[i]))));
    }
  }

  fs.chmodSync(remote(names[1]), 0);
  await nameOf(names[1]).click();
  await box("existing.txt").click();
  await button(tools, "다운로드 (2)");
  await queue.locator("li.failed").waitFor();
  assert.match(await queue.locator("li.failed").textContent(), /권한/);
  await assertDownloads(["existing.txt"]);
  fs.chmodSync(remote(names[1]), 0o600);
  await button(queue, "실패만 재시도");
  await ready();
  await assertDownloads([names[1]]);
  console.log("uncompressed downloads, original names and bytes, manual get, permission error and retry OK");

  await list.evaluate(el => {
    const dataTransfer = new DataTransfer();
    for (const name of ["drag1", "drag2"]) dataTransfer.items.add(new File([name], name));
    for (const type of ["dragover", "drop"]) {
      const event = new Event(type, {bubbles: true, cancelable: true});
      Object.assign(event, {dataTransfer});
      el.dispatchEvent(event);
    }
  });
  await nameOf("drag2").waitFor();
  assert.equal(read("drag1"), "drag1");
  assert.equal(read("drag2"), "drag2");

  // 승인한 교체도 마지막 청크 전에는 원본을 바꾸지 않는다.
  fs.writeFileSync(local("existing.txt"), Buffer.alloc(512 * 1024, 1));
  for (const name of ["waiting", "next", "never"]) fs.writeFileSync(local(name), name);
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    const resume = new Promise(resolve => { window.continueRead = resolve; });
    let reads = 0;
    Blob.prototype.arrayBuffer = async function () {
      if (++reads === 2) {
        window.paused = true;
        await resume;
      }
      return read.call(this);
    };
  });
  await upload(["existing.txt", "waiting", "next"]);
  await button(conflict, "덮어쓰기");
  await page.waitForFunction(() => window.paused);
  await button(footer, "전송 목록");
  assert.match(await footer.textContent(), /1\/3 · existing.txt · 25%/);
  await button(queue, "waiting 취소");
  await button(footer, "현재 파일 취소");
  await page.evaluate(() => continueRead());
  await ready();
  assert.equal(read("existing.txt"), "approved");
  assert.equal(read("next"), "next");
  assert.ok(!fs.existsSync(remote("waiting")));
  assert.ok(!fs.readdirSync(TEST_DIR).some(name => name.endsWith(".part")));
  await upload(["existing.txt", "never"]);
  await conflict.waitFor();
  await button(footer, "전송 목록");
  await button(queue, "전체 취소");
  await ready();
  assert.match(await footer.textContent(), /취소 2개/);
  assert.equal(await page.evaluate(() => transfers.length), 1);
  await upload(["existing.txt", "never"]);
  await conflict.waitFor();
  await page.evaluate(() => transfers[0].close());
  await footer.getByText("다시 연결").waitFor();
  assert.equal(await list.locator("tbody tr").count(), 0);
  assert.equal(await queue.locator("li").count(), 0);
  await button(footer, "다시 연결");
  await ready();
  assert.equal(read("existing.txt"), "approved");
  assert.ok(!fs.existsSync(remote("never")));
  console.log("file drop, one socket, current and pending cancel, cancel all, disconnect and cleanup OK");

  // 창을 합칠 때 모달 상태를 잃은 확인창이 다른 폴더에 적용되면 안 된다.
  fs.writeFileSync(remote("protected/existing.txt"), "child");
  await nameOf("existing.txt").click();
  await page.keyboard.press("Delete");
  const confirm = page.locator(".sftp-dialog");
  await confirm.waitFor();
  const oldForm = await confirm.locator("form").elementHandle();
  await page.setViewportSize({width: 899, height: 800});
  await page.waitForFunction(() => document.querySelectorAll(".pane").length === 1);
  if (await confirm.evaluate(el => el.matches(":modal"))) await button(confirm, "취소");
  const address = tools.getByLabel("원격 폴더 경로");
  await address.fill("protected");
  await address.press("Enter");
  await nameOf("child").waitFor();
  assert.ok(await confirm.isHidden());
  await oldForm.evaluate(form => form.dispatchEvent(new Event("submit", {cancelable: true})));
  await ready();
  assert.equal(read("existing.txt"), "approved");
  assert.equal(read("protected/existing.txt"), "child");
  await button(tools, "상위 폴더");
  await ready();
  console.log("changing folders invalidates pre-merge deletion confirmation OK");

  await page.locator('button[data-theme="dark"]').click();
  await page.setViewportSize({width: 390, height: 844});
  await page.locator("#sidebar-scrim").click({position: {x: 370, y: 400}});
  await address.fill("protected");
  await address.press("Enter");
  await nameOf("child").waitFor();
  await button(tools, "상위 폴더");
  await ready();
  await checkRenameKeyboard(page, list);
  await nameOf("existing.txt").click();
  assert.equal((await list.locator("tbody label").first().boundingBox()).height, 44);
  assert.ok(await tools.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(!await list.locator('[data-sort="mtime"]').isVisible());
  // 스크린샷을 저장하지 않을 때도 서랍이 완전히 닫힌 뒤 위치를 비교한다.
  await page.waitForFunction(() => document.body.classList.contains("sidebar-collapsed") &&
    !document.querySelector("#sidebar-toggle").getAnimations().length);
  await shot("files-mobile");
  const handle = await page.locator("#sidebar-toggle").boundingBox();
  assert.ok((await list.locator("tbody label").first().boundingBox()).x >= handle.x + handle.width);
  await button(tools, "파일 작업");
  await button(page.locator(".sftp-menu"), "속성");
  await page.locator(".sftp-dialog").waitFor();
  await page.evaluate(() => transfers[1].close());
  await footer.getByText("다시 연결").waitFor();
  assert.equal(await page.locator(".sftp-dialog[open], .sftp-dialog form").count(), 0);
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({executablePath: BROWSER_PATH});
  try {
    await check(await browser.newPage({viewport: {width: 1440, height: 900}, colorScheme: "light"}));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
