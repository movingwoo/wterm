/* 원격 이름과 속성은 항상 텍스트로만 표시한다. */
export function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(label, action, className = "") {
  const node = element("button", label, className);
  node.type = "button";
  node.onclick = action;
  return node;
}

export function sizeLabel(size) {
  if (size == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index++;
  }
  return size.toFixed(index ? 1 : 0) + " " + units[index];
}

export function dateLabel(seconds) {
  if (seconds == null) return "—";
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  const two = n => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate()) +
    " " + two(date.getHours()) + ":" + two(date.getMinutes());
}

export function modeLabel(mode) {
  return mode == null ? "—" : mode.toString(8).padStart(3, "0");
}

export function validName(name) {
  return !!name.trim() && name !== "." && name !== ".." && !/[/\\\0]/.test(name) &&
    new TextEncoder().encode(name).length <= 1024;
}

function permissionEditor(form, item) {
  const info = element("dl");
  for (const [key, value] of [
    ["이름", item.name], ["크기", item.directory ? "폴더" : sizeLabel(item.size)],
    ["수정일", dateLabel(item.mtime)], ["소유자", item.owner ?? "—"],
    ["현재 권한", modeLabel(item.permissions)],
  ]) {
    info.append(element("dt", key), element("dd", value));
  }
  form.append(info);
  if (item.permissions == null) return null;
  const octal = element("input");
  octal.value = modeLabel(item.permissions & 0o777);
  octal.required = true;
  octal.maxLength = 3;
  octal.pattern = "[0-7]{3}";
  octal.inputMode = "numeric";
  const label = element("label", "권한 (8진수)", "sftp-octal");
  label.append(octal);
  const grid = element("fieldset", "", "sftp-modes");
  const checks = [];
  grid.setAttribute("aria-label", "권한 설정");
  for (const col of ["", "읽기", "쓰기", "실행"]) grid.append(element("span", col));
  for (const who of ["소유자", "그룹", "기타"]) {
    grid.append(element("span", who));
    for (const what of ["읽기", "쓰기", "실행"]) {
      const box = element("input");
      box.type = "checkbox";
      box.setAttribute("aria-label", who + " " + what);
      checks.push(box);
      const cell = element("label");
      cell.append(box);
      grid.append(cell);
    }
  }
  octal.oninput = () => {
    if (!octal.validity.valid) return;
    const mode = parseInt(octal.value, 8);
    checks.forEach((box, index) => { box.checked = !!(mode & (0o400 >> index)); });
  };
  grid.onchange = () => {
    octal.value = modeLabel(checks.reduce((mode, box) => mode * 2 + Number(box.checked), 0));
  };
  octal.oninput();
  form.append(grid, label);
  return octal;
}

export function createFileDialog(host, change, currentPath) {
  const dialog = element("dialog", "", "sftp-dialog");
  host.append(dialog);
  function close() {
    dialog.close();
    dialog.replaceChildren();
  }
  dialog.oncancel = event => {
    event.preventDefault();
    close();
  };

  function open(op, items) {
    if (dialog.open) close();
    const path = currentPath();
    const form = element("form");
    const title = { mkdir: "새 폴더", delete: "삭제 확인", chmod: "속성" }[op];
    dialog.setAttribute("aria-label", title);
    form.append(element("h2", title), element("p", path, "sftp-location"));
    const cancel = button("취소", close);
    const submit = element("button", "적용");
    submit.type = "submit";
    let field;
    if (op === "mkdir") {
      field = element("input");
      field.required = true;
      field.setAttribute("aria-label", "폴더 이름");
      field.placeholder = "폴더 이름";
      field.oninput = () => field.setCustomValidity("");
      form.append(field);
      submit.textContent = "만들기";
    } else if (op === "delete") {
      const names = element("ul");
      for (const item of items) names.append(element("li", item.name + (item.directory ? "/" : "")));
      form.append(element("strong", "선택한 항목 " + items.length + "개를 삭제할까요?"), names,
        element("p", "일반 파일과 빈 폴더만 삭제합니다. 삭제 후 되돌릴 수 없습니다."));
      submit.textContent = "삭제";
      submit.className = "danger";
    } else {
      field = permissionEditor(form, items[0]);
      if (!field) {
        cancel.textContent = "닫기";
        submit.hidden = true;
      }
    }
    const actions = element("footer");
    actions.append(cancel, submit);
    form.append(actions);
    form.onsubmit = event => {
      event.preventDefault();
      if (submit.hidden || !dialog.contains(form)) return;
      if (!dialog.open || !dialog.matches(":modal") || currentPath() !== path) {
        close();
        return;
      }
      if (op === "mkdir" && !validName(field.value)) {
        field.setCustomValidity("경로 구분자 없이 새 폴더 이름을 입력하세요.");
        field.reportValidity();
        return;
      }
      close();
      if (op === "mkdir") change([{ type: op, name: field.value }]);
      if (op === "delete") change(items.map(({ name, directory }) => ({ type: op, name, directory, confirm: true })));
      if (op === "chmod") change([{ type: op, name: items[0].name, mode: parseInt(field.value, 8) }]);
    };
    dialog.replaceChildren(form);
    dialog.showModal();
    (field || cancel).focus();
  }
  return { open, close };
}
