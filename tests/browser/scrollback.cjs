// 390px 터미널의 실제 스크롤 위치와 검색 결과에 그려진 색을 검사한다.
const assert = require("node:assert/strict");
const viewport = require("./support/viewport.cjs");
const { TEST_BASE, TEST_PWD, BROWSER = "webkit", BROWSER_PATH } = process.env;

async function checkKeyboard(page) {
  // 화면 키보드가 레이아웃을 바꾸지 않고 보이는 영역만 줄이는 경우를 재현한다.
  const rows = await page.evaluate(() => testTerm.rows);
  const height = 460, top = 18;
  await viewport(page, height, top);
  await page.waitForFunction(before => testTerm.rows < before, rows);
  const reduced = await page.evaluate(() => testTerm.rows);
  const bar = await page.locator("#key-bar").boundingBox();
  const screen = await page.locator(".xterm-screen").boundingBox();
  assert.equal(bar.y + bar.height, top + height);
  assert.ok(screen.y >= top && screen.y + screen.height <= bar.y);
  const handle = await page.locator("#sidebar-toggle").boundingBox();
  assert.equal(handle.y + handle.height / 2, top + height / 2);
  await page.locator(".pane-search-btn").click();
  await page.locator(".search-bar input").waitFor();
  // iPhone Safari는 작은 입력란을 선택하면 페이지 전체를 확대한다.
  for (const selector of ["#login-password", ".xterm-helper-textarea", ".search-bar input"]) {
    const size = await page.locator(selector).evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(size >= 16, `${selector} font size ${size}px`);
  }
  assert.deepEqual(await page.locator("#key-bar").boundingBox(), bar);
  await page.keyboard.press("Escape");
  await viewport(page, height / 2, top / 2, 2);
  assert.deepEqual(await page.locator("#key-bar").boundingBox(), bar);
  assert.equal(await page.evaluate(() => testTerm.rows), reduced);
  // 확대를 유지한 채 키보드를 닫고 가로로 회전해도 이전 세로 위치가 남지 않는다.
  await viewport(page, 411, 420);
  await viewport(page, 411 / 1.1, 420, 1.1);
  const portrait = page.viewportSize();
  await viewport(page, portrait.height / 1.1, 0, 1.1);
  const restored = await page.locator("#terminal-pane").boundingBox();
  assert.equal(restored.y, 0);
  assert.equal(restored.height, portrait.height);
  await page.setViewportSize({width: portrait.height, height: portrait.width});
  await viewport(page, portrait.width / 1.1, 0, 1.1);
  const landscape = await page.locator("#terminal-pane").boundingBox();
  assert.equal(landscape.y, 0);
  assert.equal(landscape.height, portrait.width);
  await page.setViewportSize(portrait);
  await viewport(page);
  await page.waitForFunction(before => testTerm.rows === before, rows);
  assert.equal(await page.locator("#key-bar").evaluate(el => el.getBoundingClientRect().bottom), page.viewportSize().height);
}

async function checkNotice(page, text, initial) {
  // 이미 버퍼에 기록된 안내문도 배경이 바뀌면 함께 바뀌어야 한다.
  const row = page.locator(".xterm-rows > div").filter({hasText: text});
  await row.waitFor();
  const next = initial === "light" ? "dark" : "light";
  for (const colorScheme of [initial, next, initial]) {
    await page.emulateMedia({colorScheme});
    await page.waitForFunction(scheme => matchMedia(`(prefers-color-scheme: ${scheme})`).matches &&
      testTerm.options.theme.background ===
      getComputedStyle(document.documentElement).getPropertyValue("--term-bg").trim(), colorScheme);
    const ratio = await row.evaluate(line => {
      function luminance(rgb) {
        const [r, g, b] = rgb.match(/\d+/g).map(n => n / 255)
          .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const fg = luminance(getComputedStyle(line.firstElementChild).color);
      const viewport = line.closest(".xterm").querySelector(".xterm-scrollable-element");
      const bg = luminance(getComputedStyle(viewport).backgroundColor);
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    });
    assert.ok(ratio >= 4.5, `${text} / ${colorScheme} contrast ${ratio.toFixed(2)}`);
  }
}

async function checkScroll(page) {
  const screen = page.locator(".xterm-screen");
  const box = await screen.boundingBox();
  const x = box.x + box.width / 2;
  const top = box.y + box.height / 5;
  const bottom = box.y + box.height * 4 / 5;
  const cdp = BROWSER === "chromium" && await page.context().newCDPSession(page);
  const position = () => page.evaluate(() => testTerm.buffer.active.viewportY);
  async function swipe(from, to) {
    // Chromium은 브라우저 입력 경로를 거친다. 나머지 엔진은 같은 좌표를 DOM에 전달한다.
    const points = Array.from({length: 41}, (_, i) => from + (to - from) * i / 40);
    if (cdp) {
      for (const [i, y] of points.entries()) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: i ? "touchMove" : "touchStart", touchPoints: [{x, y}],
        });
      }
      await cdp.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    } else {
      await screen.evaluate((el, {x, points}) => {
        function touch(type, touches) {
          const event = new Event(type, {bubbles: true, cancelable: true});
          Object.defineProperty(event, "touches", {value: touches});
          el.dispatchEvent(event);
        }
        points.forEach((y, i) => touch(i ? "touchmove" : "touchstart", [{clientX: x, clientY: y}]));
        touch("touchend", []);
      }, {x, points});
    }
  }
  await page.evaluate(() => {
    testTerm.blur();
    window.focusCount = 0;
    testTerm.textarea.addEventListener("focus", () => focusCount++);
  });
  const initial = await position();
  assert.ok(initial > 100);
  await swipe(top, bottom);
  const first = await position();
  await swipe(top, bottom);
  const second = await position();
  await swipe(bottom, top);
  const back = await position();
  console.log(BROWSER, "scrollback", {initial, first, second, back});
  assert.ok(second < first && first < initial && back > second);
  // 손가락을 한 행보다 조금씩 움직여도 전체 이동 거리가 반영되어야 한다.
  const rows = await page.evaluate(() => testTerm.rows);
  assert.ok(Math.abs((initial - first) - rows * 0.6) < 2);
  assert.equal(await page.evaluate(() => focusCount), 0);
  // 마우스 보고를 켠 프로그램은 일반 버퍼를 쓰더라도 스크롤을 가로채지 않는다.
  const write = data => page.evaluate(text => new Promise(resolve => testTerm.write(text, resolve)), data);
  await write("\x1b[?1000h");
  await swipe(top, bottom);
  assert.equal(await position(), back);
  await write("\x1b[?1000l");
  await screen.tap();
  await page.waitForFunction(() => document.activeElement === testTerm.textarea);
  await page.evaluate(() => testTerm.scrollToBottom());
  if (cdp) await cdp.detach();
}

async function checkSearch(page) {
  await page.locator(".pane-search-btn").click();
  const input = page.locator(".search-bar input");
  await input.fill("WT-MATCH");
  await page.locator(".search-result").getByText(/^[12]\/2$/).waitFor();

  async function colors() {
    // 애드온에 전달한 값과 별개로 DOM에서 선택 영역이 결과 배경을 덮을 수 있다.
    const result = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const token = key => {
        const style = document.createElement("span").style;
        style.backgroundColor = getComputedStyle(document.documentElement).getPropertyValue("--term-search-" + key);
        return style.backgroundColor;
      };
      const rows = [...document.querySelectorAll(".xterm-rows > div")];
      const selected = testTerm.getSelectionPosition().start.y - testTerm.buffer.active.viewportY;
      const matches = rows.filter(row => row.textContent.startsWith("WT-MATCH"));
      return {
        selected: matches.indexOf(rows[selected]),
        actual: matches.map(row => getComputedStyle(row.firstElementChild).backgroundColor),
        active: token("active"), other: token("match"),
      };
    });
    assert.equal(result.actual.length, 2);
    assert.ok(result.selected === 0 || result.selected === 1);
    assert.equal(result.actual[result.selected], result.active);
    assert.equal(result.actual[1 - result.selected], result.other);
    return result.selected;
  }
  const initial = await colors();
  await page.evaluate(() => testTerm.focus());
  assert.equal(await colors(), initial);
  await input.press("Enter");
  assert.notEqual(await colors(), initial);
  await input.press("Shift+Enter");
  assert.equal(await colors(), initial);
  await page.emulateMedia({colorScheme: "dark"});
  await colors();
  await input.press("Escape");
  await page.locator(".xterm-find-result-decoration").first().waitFor({state: "detached"});
  console.log(BROWSER, "active and other search colors, focus, Enter, Shift+Enter and theme change OK");
}

(async () => {
  const browser = await require("playwright")[BROWSER].launch({executablePath: BROWSER_PATH});
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true, colorScheme: "light"});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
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
    await page.locator(".project").filter({hasText: "local"}).locator(".shell-row button").first().click();
    const rows = page.locator(".xterm-rows");
    await rows.filter({hasText: /[$%#] /}).waitFor();
    await checkNotice(page, "[W-Term] 셸 세션", "light");
    await checkKeyboard(page);
    await page.keyboard.insertText("for i in {1..150}; do echo row-$i; done; printf 'WT-%s-1\\nWT-%s-2\\n' MATCH MATCH");
    await page.keyboard.press("Enter");
    await rows.filter({hasText: "WT-MATCH-2"}).waitFor();
    await checkScroll(page);
    await checkSearch(page);
    await page.evaluate(() => testTerm.focus());
    await page.keyboard.insertText("true; exit");
    await page.keyboard.press("Enter");
    await checkNotice(page, "[W-Term] 세션이 종료", "dark");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
