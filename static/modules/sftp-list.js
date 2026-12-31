import { imageName } from "./image-link.js";
import { button, createFileDialog, dateLabel, element, modeLabel, sizeLabel, validName } from "./sftp-ui.js";

const collator = new Intl.Collator("ko", { numeric: true });

export function createFileList(host, { note, navigate, change, upload, download, preview }) {
  const toolbar = element("div", "", "sftp-tools");
  // 입력 중인 경로와 서버가 마지막으로 확인한 폴더를 분리한다.
  let cwd = "";
  const path = element("input", "", "sftp-path");
  path.setAttribute("aria-label", "원격 폴더 경로");
  path.placeholder = "경로 입력 후 Enter";
  path.autocomplete = "off";
  path.autocapitalize = "off";
  path.spellcheck = false;
  path.enterKeyHint = "go";
  function showPath() {
    path.value = cwd;
    path.title = cwd;
    path.scrollLeft = path.scrollWidth;
  }
  path.onfocus = () => path.select();
  path.onblur = showPath;
  path.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229 || !["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    const value = path.value;
    path.blur();
    if (event.key === "Enter" && value.trim()) navigate({ path: value });
    else list.focus({ preventScroll: true });
  };
  const summary = element("small", "", "sftp-selected");
  const list = element("div", "", "sftp-list");
  list.tabIndex = 0;
  const table = element("table");
  table.setAttribute("aria-label", "원격 파일");
  const header = table.createTHead().insertRow();
  const body = table.createTBody();
  list.append(table);
  const picker = element("input");
  picker.type = "file";
  picker.multiple = true;
  picker.hidden = true;
  picker.onchange = () => {
    const files = Array.from(picker.files);
    picker.value = "";
    if (files.length) upload(files);
  };
  const parent = button("상위 폴더", () => navigate({ name: ".." }));
  const refresh = button("새로고침", () => navigate());
  const send = button("업로드", () => picker.click());
  const save = button("다운로드 (0)", () => download(selected().filter(item => !item.directory)), "sftp-save");
  function showImage(item) {
    if (item && !item.directory && imageName(item.name)) {
      preview((cwd === "/" ? "" : cwd) + "/" + item.name);
    }
  }
  const viewImage = button("미리보기", () => showImage(selected()[0]), "sftp-preview");
  viewImage.hidden = true;
  const more = button("⋯", () => {
    const box = more.getBoundingClientRect();
    if (menu.hidden) openMenu(box.right, box.bottom + 4);
    else closeMenu();
  }, "sftp-more");
  more.setAttribute("aria-label", "파일 작업");
  more.setAttribute("aria-expanded", "false");
  toolbar.append(parent, path, refresh, send, viewImage, save, more, picker);

  const menu = element("div", "", "sftp-menu");
  menu.hidden = true;
  host.append(menu);
  const dialog = createFileDialog(host, change, () => cwd);
  let menuEvents;
  let entries = [];
  let failures = new Map();
  let sort = "name";
  let ascending = true;
  let anchor = null;
  let editing = null;
  const selection = new Set();
  const rows = new Map();
  const all = element("input");
  all.type = "checkbox";
  all.setAttribute("aria-label", "전체 선택");
  all.onchange = () => selectAll(all.checked);
  const check = element("th");
  const checkLabel = element("label");
  checkLabel.append(all);
  check.append(checkLabel);
  header.append(check);
  for (const [key, title] of [["name", "이름"], ["size", "크기"], ["mtime", "수정일"]]) {
    const th = element("th");
    th.dataset.sort = key;
    th.append(button(title, () => {
      ascending = sort !== key || !ascending;
      sort = key;
      anchor = null;
      draw();
    }));
    header.append(th);
  }
  header.append(element("th", "권한"), element("th", "소유자"));

  function selected() {
    return entries.filter(item => selection.has(item.name));
  }

  function updateSelection() {
    const items = selected();
    const files = items.filter(item => !item.directory);
    for (const [name, { row, box }] of rows) {
      const on = selection.has(name);
      if (box.checked !== on) box.checked = on;
      row.classList.toggle("chosen", on);
    }
    all.disabled = !entries.length;
    all.checked = items.length > 0 && items.length === entries.length;
    all.indeterminate = items.length > 0 && !all.checked;
    viewImage.hidden = items.length !== 1 || files.length !== 1 || !imageName(files[0].name);
    save.disabled = !files.length;
    save.textContent = "다운로드 (" + files.length + ")";
    const total = files.some(file => file.size == null) ? null : files.reduce((sum, file) => sum + file.size, 0);
    note.textContent = !entries.length ? "빈 폴더입니다." : "항목 " + entries.length + "개";
    summary.hidden = items.length === 0;
    summary.textContent = items.length ? "선택 " + items.length + "개 · " + sizeLabel(total) : "";
  }

  function selectAll(on) {
    selection.clear();
    if (on) for (const item of entries) selection.add(item.name);
    anchor = null;
    updateSelection();
  }

  function choose(item, event, toggle = false) {
    const add = event.ctrlKey || event.metaKey;
    if (event.shiftKey && anchor) {
      if (!add) selection.clear();
      const a = entries.indexOf(anchor), b = entries.indexOf(item);
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selection.add(entries[i].name);
    } else {
      if (!toggle && !add) selection.clear();
      if (selection.has(item.name)) selection.delete(item.name);
      else selection.add(item.name);
      anchor = item;
    }
    updateSelection();
  }

  function draw() {
    const scroll = list.scrollTop;
    rows.clear();
    for (const th of header.querySelectorAll("[data-sort]")) {
      th.setAttribute("aria-sort", th.dataset.sort !== sort ? "none" : ascending ? "ascending" : "descending");
    }
    entries.sort((a, b) => {
      if (a.directory !== b.directory) return a.directory ? -1 : 1;
      const byName = collator.compare(a.name, b.name);
      const order = sort === "name" ? byName : (a[sort] ?? -1) - (b[sort] ?? -1);
      return (ascending ? order : -order) || byName;
    });
    const fragment = document.createDocumentFragment();
    for (const item of entries) {
      const row = element("tr", "", item.directory ? "folder" : "file");
      const box = element("input");
      box.type = "checkbox";
      box.setAttribute("aria-label", item.name + " 선택");
      const label = element("label");
      label.append(box);
      row.insertCell().append(label);
      const cell = row.insertCell();
      const name = element(item.directory ? "button" : "span", "", "sftp-name");
      name.title = item.name;
      const dot = item.name.lastIndexOf(".");
      const stem = element("span");
      stem.dir = "auto";
      if (!item.directory && dot > 0 && dot < item.name.length - 1) {
        stem.textContent = item.name.slice(0, dot);
        name.append(stem, element("span", item.name.slice(dot), "extension"));
      } else {
        stem.textContent = item.name;
        name.append(stem);
      }
      if (!item.directory && imageName(item.name)) {
        name.classList.add("image-file");
        name.ondblclick = () => showImage(item);
      }
      cell.append(name);
      if (failures.has(item.name)) {
        row.classList.add("failed");
        const reason = failures.get(item.name);
        const issue = element("span", "!", "sftp-issue");
        issue.title = reason;
        issue.setAttribute("aria-label", reason);
        cell.prepend(issue);
      }
      row.insertCell().textContent = item.directory ? "폴더" : sizeLabel(item.size);
      row.insertCell().textContent = dateLabel(item.mtime);
      row.insertCell().textContent = modeLabel(item.permissions);
      const owner = row.insertCell();
      owner.title = owner.textContent = item.owner ?? "—";
      rows.set(item.name, { row, name, box });
      row.onclick = event => {
        if (editing || event.target === label) return;
        if (item.directory && name.contains(event.target) && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
          navigate({ name: item.name });
          return;
        }
        choose(item, event, event.target === box);
        if (document.activeElement !== box) list.focus({ preventScroll: true });
        if (failures.has(item.name)) note.textContent = item.name + " · " + failures.get(item.name);
      };
      row.oncontextmenu = event => {
        if (editing) return;
        event.preventDefault();
        if (!selection.has(item.name)) choose(item, {});
        openMenu(event.clientX, event.clientY);
      };
      fragment.append(row);
    }
    body.replaceChildren(fragment);
    list.scrollTop = scroll;
    updateSelection();
  }

  function rename(item) {
    const { name, row } = rows.get(item.name);
    const input = element("input", "", "sftp-rename");
    input.setAttribute("aria-label", "새 이름");
    input.value = item.name;
    name.hidden = true;
    name.after(input);
    // 포커스 뒤 화면 키보드가 열리면 목록이 줄어든 뒤에도 편집 행을 보이게 한다.
    const observer = new ResizeObserver(() => {
      if (document.activeElement === input) row.scrollIntoView({block: "nearest"});
    });
    observer.observe(list);
    function finish() {
      observer.disconnect();
      input.onblur = null;
      input.remove();
      name.hidden = false;
      editing = null;
    }
    editing = finish;
    input.onblur = finish;
    input.oninput = () => input.setCustomValidity("");
    input.onkeydown = event => {
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      const next = input.value;
      if (event.key === "Enter" && !validName(next)) {
        input.setCustomValidity("경로 구분자 없이 새 이름을 입력하세요.");
        input.reportValidity();
        return;
      }
      finish();
      list.focus({ preventScroll: true });
      if (event.key === "Enter" && next !== item.name) change([{type: "rename", name: item.name, new_name: next}]);
    };
    row.scrollIntoView({block: "nearest"});
    input.focus();
    input.select();
  }

  function action(op) {
    const items = selected();
    closeMenu();
    if (op === "rename") rename(items[0]);
    else dialog.open(op, items);
  }

  function closeMenu() {
    menuEvents?.abort();
    menu.hidden = true;
    more.setAttribute("aria-expanded", "false");
  }

  function openMenu(x, y) {
    closeMenu();
    menu.replaceChildren();
    const count = selection.size;
    for (const [op, title, ok] of [["mkdir", "새 폴더", true], ["rename", "이름 변경", count === 1],
      ["chmod", "속성", count === 1], ["delete", "삭제", count > 0]]) {
      const choice = button(title, () => action(op), op === "delete" ? "danger" : "");
      choice.disabled = !ok;
      menu.append(choice);
    }
    menu.hidden = false;
    more.setAttribute("aria-expanded", "true");
    const rect = host.getBoundingClientRect();
    menu.style.left = Math.max(0, Math.min(x - rect.left, rect.width - menu.offsetWidth - 4)) + "px";
    menu.style.top = Math.max(0, Math.min(y - rect.top, rect.height - menu.offsetHeight - 4)) + "px";
    menuEvents = new AbortController();
    const options = { signal: menuEvents.signal, capture: true };
    const outside = event => {
      if (!menu.contains(event.target) && event.target !== more) closeMenu();
    };
    document.addEventListener("pointerdown", outside, options);
    document.addEventListener("focusin", outside, options);
    menu.onkeydown = event => {
      if (event.key === "Escape") {
        closeMenu();
        list.focus();
      }
    };
    menu.querySelector("button:enabled").focus({ preventScroll: true });
  }

  list.onkeydown = event => {
    if (editing || event.isComposing || !menu.hidden || list.inert) return;
    if ((event.ctrlKey || event.metaKey) && event.code === "KeyA") {
      event.preventDefault();
      selectAll(true);
    } else if (!event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "F2" && selection.size === 1) {
        event.preventDefault();
        action("rename");
      } else if (event.key === "Delete" && selection.size) {
        event.preventDefault();
        action("delete");
      }
    }
  };

  function render(data, errors = new Map()) {
    const changed = cwd !== data.path;
    if (changed) {
      dialog.close();
      list.scrollTop = 0;
      selection.clear();
    }
    anchor = null;
    cwd = data.path;
    showPath();
    failures = errors;
    parent.disabled = data.path === "/";
    entries = data.entries;
    const names = new Set(entries.map(item => item.name));
    for (const name of selection) if (!names.has(name)) selection.delete(name);
    draw();
    return changed;
  }

  function lock(busy) {
    toolbar.inert = list.inert = busy;
    if (busy) {
      dialog.close();
      closeMenu();
      editing?.();
    }
  }

  function clear() {
    lock(true);
    entries = [];
    anchor = null;
    rows.clear();
    selection.clear();
    picker.value = "";
    failures.clear();
    cwd = "";
    showPath();
    body.replaceChildren();
    updateSelection();
  }
  return { toolbar, list, summary, render, lock, clear };
}
