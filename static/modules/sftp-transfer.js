import { button, element, sizeLabel } from "./sftp-ui.js";

// 탭 한 개에 대기열 하나. 파일 사이에서도 이전 요청 또는 취소 응답을 먼저 받는다.
export function createTransfers({ note, run, refresh, errorText }) {
  const panel = element("section", "", "sftp-queue");
  panel.setAttribute("aria-label", "전송 목록");
  const rows = element("ol");
  const controls = element("div");
  const retry = button("실패만 재시도", () => start(jobs.filter(job => job.state === "실패")));
  const cancelAll = button("전체 취소", () => jobs.forEach(cancel));
  const collapse = button("접기", () => expand(false));
  controls.append(retry, cancelAll, collapse);
  panel.append(controls, rows);
  const toggle = button("전송 목록", () => expand(panel.hidden), "sftp-toggle");
  const stop = button("취소", () => cancel(current));
  stop.setAttribute("aria-label", "현재 파일 취소");
  const progress = element("progress");
  progress.setAttribute("aria-label", "파일 전송 진행률");
  const filename = element("span", "", "sftp-current");
  const percentage = element("span");
  const conflict = element("div", "", "sftp-conflict");
  const prompt = element("span");
  const replace = button("덮어쓰기", () => answer(true));
  const skip = button("건너뛰기", () => answer(false));
  conflict.append(prompt, replace, skip);

  let jobs = [];
  let current;
  let answer;
  let chunk;
  let busy = false;

  function expand(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }

  function lock(value) {
    busy = value;
    retry.disabled = busy;
    for (const job of jobs) job.receive.disabled = busy;
  }

  function update(job, state, reason = "") {
    job.state = state;
    job.status.textContent = reason ? state + " · " + reason : state;
    job.row.classList.toggle("failed", state === "실패");
    job.cancel.hidden = !["대기", "전송 중"].includes(state);
    job.receive.hidden = job.upload || state !== "전달 완료";
    if (state === "완료" || state === "취소" || state === "건너뜀") job.file = null;
  }

  function cancel(job) {
    if (!job || job.finalizing) return;
    if (job.state === "대기") update(job, "취소");
    if (job !== current) return;
    job.cancelled = true;
    job.cancel.disabled = stop.disabled = true;
    note.textContent = "전송 취소 중…";
    answer?.(false);
  }

  function clear() {
    cancel(current);
    jobs = [];
    current = null;
    answer = null;
    rows.replaceChildren();
    toggle.hidden = conflict.hidden = progress.hidden = stop.hidden = true;
    filename.title = filename.textContent = "";
    prompt.textContent = "";
    expand(false);
  }

  function createJob(item, upload) {
    const { name, size } = item;
    const title = element("span", name);
    title.title = name;
    const job = {
      name, size, upload, file: upload ? item : null,
      row: element("li"), status: element("span"),
      cancel: button("취소", () => cancel(job)),
      receive: button("받기", () => start([job])),
    };
    job.cancel.setAttribute("aria-label", name + " 취소");
    job.receive.setAttribute("aria-label", name + " 받기");
    job.receive.title = "자동 다운로드가 차단되면 이 파일만 다시 받습니다";
    job.row.append(title, job.status, job.cancel, job.receive);
    rows.append(job.row);
    update(job, "대기");
    return job;
  }

  function advance(job, value) {
    progress.value = value;
    const percent = job.size ? Math.floor(value / job.size * 100) : 100;
    percentage.textContent = " · " + percent + "%";
    job.status.textContent = percent + "% · " + sizeLabel(job.size);
  }

  function finalize(job) {
    job.finalizing = true;
    job.cancel.disabled = stop.disabled = true;
  }

  async function put(job, request) {
    const command = { type: "put", name: job.name, size: job.size };
    try {
      await request(command);
    } catch (error) {
      if (error.message !== "exists" || job.cancelled) throw error;
      prompt.textContent = "‘" + job.name + "’ 파일이 이미 있습니다.";
      conflict.hidden = false;
      const overwrite = await new Promise(resolve => { answer = resolve; });
      if (job !== current) return;
      answer = null;
      conflict.hidden = true;
      prompt.textContent = "";
      if (!overwrite || job.cancelled) return "건너뜀";
      await request({ ...command, overwrite: true });
    }
    job.open = true;
    for (let offset = 0; offset < job.size && !job.cancelled; offset += chunk) {
      const data = await job.file.slice(offset, offset + chunk).arrayBuffer();
      if (job.cancelled) return;
      await request(data);
      if (!job.cancelled) advance(job, offset + data.byteLength);
    }
    if (job.cancelled) return;
    finalize(job);
    await request({ type: "finish" });
    job.open = false;
    return "완료";
  }

  async function get(job, request, single) {
    // 큰 파일은 지원 브라우저에서 선택한 파일로 직접 쓴다.
    // 저장 대화상자는 사용자 동작이 있는 단건 다운로드에서만 연다.
    const destination = single && job.size >= 16 * 1024 * 1024 && window.showSaveFilePicker
      ? await window.showSaveFilePicker({ suggestedName: job.name }) : null;
    if (job.cancelled) return;
    const parts = [];
    let writer;
    try {
      if (destination) writer = await destination.createWritable();
      if (job.cancelled) return;
      const meta = await request({ type: "get", name: job.name });
      job.open = true;
      if (job.cancelled) return;
      job.size = meta.size;
      progress.max = job.size || 1;
      let received = 0;
      while (!job.cancelled) {
        const data = await request({ type: "next" });
        if (data.type === "done") {
          job.open = false;
          break;
        }
        if (job.cancelled) return;
        if (writer) await writer.write(data);
        else parts.push(data);
        received += data.byteLength;
        if (!job.cancelled) advance(job, received);
      }
      if (job.cancelled) return;
      if (received !== job.size) throw new Error("truncated");
      finalize(job);
      if (writer) {
        await writer.close();
        writer = null;
      } else {
        const link = element("a");
        link.download = job.name;
        link.href = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
        link.click();
        // 재다운로드는 새 요청으로 처리해 이전 파일들의 Blob을 보관하지 않는다.
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
      return "전달 완료";
    } finally {
      if (writer) await writer.abort().catch(() => {});
    }
  }

  async function process(batch, request) {
    const active = jobs;
    const uploading = batch[0].upload;
    toggle.hidden = cancelAll.hidden = progress.hidden = stop.hidden = false;
    retry.hidden = true;
    for (const job of batch) {
      Object.assign(job, { cancelled: false, open: false, finalizing: false });
      job.cancel.disabled = false;
      update(job, "대기");
    }
    for (const [i, job] of batch.entries()) {
      if (active !== jobs) return;
      if (job.state === "취소") continue;
      current = job;
      filename.title = filename.textContent = job.name;
      note.replaceChildren((i + 1) + "/" + batch.length + " · ", filename, percentage);
      progress.max = job.size || 1;
      stop.disabled = false;
      update(job, "전송 중");
      advance(job, 0);
      let result, reason;
      try {
        result = uploading ? await put(job, request) : await get(job, request, batch.length === 1);
      } catch (error) {
        if (error.message === "connection") throw error;
        if (error.message === "directory-changed") {
          clear();
          throw error;
        }
        if (error.name === "AbortError") job.cancelled = true;
        result = "실패";
        reason = errorText(error);
      }
      if (active !== jobs) return;
      if (job.open) await request({ type: "cancel" });
      update(job, job.cancelled ? "취소" : result, reason);
      current = null;
    }
    progress.hidden = stop.hidden = cancelAll.hidden = true;
    retry.hidden = !jobs.some(job => job.state === "실패");
    if (!retry.hidden) expand(true);
    if (uploading) await refresh(request);
    if (active !== jobs) return;
    const totals = new Map();
    for (const job of batch) totals.set(job.state, (totals.get(job.state) || 0) + 1);
    const summary = Array.from(totals, ([state, count]) => state + " " + count + "개").join(" · ");
    note.textContent = (uploading ? "업로드 " : "다운로드 ") + summary;
  }

  function start(batch) {
    if (batch.length) run(request => process(batch, request));
  }

  function enqueue(items, upload) {
    if (busy || !items.length) return;
    clear();
    jobs = items.map(item => createJob(item, upload));
    start(jobs);
  }

  clear();
  return { panel, conflict, toggle, progress, stop, lock, clear, enqueue, setChunk(size) { chunk = size; } };
}
