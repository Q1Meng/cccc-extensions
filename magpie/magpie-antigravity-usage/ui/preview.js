(() => {
  "use strict";
  const root = document.getElementById("agy-preview");
  if (!root) return;
  const target = root.querySelector("[data-target]");
  const selector = root.querySelector("select");
  const test = root.querySelector("textarea");
  const reading = root.querySelector("[data-reading]");
  const open = root.querySelector("[data-open]");
  const signal = root.querySelector("[data-signal]");
  let rows = [],
    visible = true,
    loading = false,
    version = 0;
  let retryAt = 0;
  const captions = {
    ready: "已连接",
    assembling: "正在组装",
    waiting: "等待确认",
    approved: "已确认",
    forwarded: "转发中",
    automatic: "自动任务",
    denied: "已取消",
    expired: "超时未发送",
    finished: "本轮结束",
    failed: "本轮中止",
  };
  const bytes = (n) => (Number.isSafeInteger(n) ? n.toLocaleString("zh-CN") + " B" : "—");
  const units = (s) => new TextEncoder().encode(s).length;
  const active = () => rows[Number(selector.value) || 0];
  const id = (s) => (s ? JSON.stringify([s.group, s.actor]) : "");
  function el(parent, tag, name, cls) {
    const n = document.createElement(tag);
    n.textContent = name;
    if (cls) n.className = cls;
    parent.appendChild(n);
    return n;
  }
  function demo() {
    const s = active(),
      raw = units(test.value),
      base = s?.last?.plain_bytes;
    reading.textContent =
      "文字 " +
      bytes(raw) +
      (base != null
        ? " · 整包粗估 ≈ " + bytes(base + units(JSON.stringify(test.value)) - 2)
        : " · 尚无主请求基准");
  }
  function render() {
    const s = active();
    const waiting = s?.phase === "waiting" || s?.phase === "assembling";
    const alive = s && Math.abs(Date.now() - s.heartbeat) < 16000;
    const left = Math.max(0, Math.ceil(((s?.expires || 0) - Date.now()) / 1000));
    signal.textContent = alive
      ? waiting && !left
        ? "等待状态更新"
        : captions[s.phase] || "在线"
      : "等待成员上线";
    root.classList.toggle("ag-wait", Boolean(waiting && alive && left));
    open.textContent = alive && waiting && left ? "去 CCCC 确认或取消" : "打开 CCCC";
    const frag = document.createDocumentFragment();
    if (alive) {
      const body = waiting ? s.main : s.last;
      const label = waiting ? "首笔主请求" : "最近主请求";
      const head = el(frag, "div", "", "ag-row");
      el(head, "span", s.actor + (s.model ? " · " + s.model : ""));
      if (waiting && left) el(head, "strong", left + " 秒后取消");
      const grid = el(frag, "div", "", "ag-grid");
      for (const [key, value] of [
        [label, bytes(body?.plain_bytes)],
        ["编码后", bytes(body?.encoded_bytes)],
        ["本轮首笔辅助请求", bytes(s.aux?.plain_bytes)],
      ]) {
        const cell = el(grid, "div", "");
        el(cell, "small", key);
        el(cell, "b", value);
      }
      if (!waiting && s.draft) {
        const d = s.draft;
        el(
          frag,
          "div",
          "CCCC 草稿 " +
            bytes(d.raw) +
            (d.files ? " · " + d.files + " 个附件另计" : "") +
            (body?.plain_bytes != null ? " · 整包粗估 ≈ " + bytes(body.plain_bytes + d.delta) : ""),
          "ag-hint"
        );
      }
      if (waiting) el(frag, "div", "尚未转给 Google。请到对应小组的确认卡决定本轮是否发送。", "ag-hint");
    } else el(frag, "div", "反重力成员连接后，这里会同步草稿字节数和发送前实测值。", "ag-hint");
    target.replaceChildren(frag);
    demo();
  }
  globalThis.agyPreviewUpdate = (data) => {
    if (!Array.isArray(data)) return;
    const prev = id(active());
    const next = data.filter(
      (s) =>
        typeof s?.actor === "string" &&
        typeof s.group === "string" &&
        Math.abs(Date.now() - s.heartbeat) < 16000
    );
    const prevPending = rows.some((s) => s.phase === "waiting");
    if (JSON.stringify(rows.map(id)) !== JSON.stringify(next.map(id))) {
      selector.replaceChildren(
        ...next.map((s, i) => {
          const option = document.createElement("option");
          option.value = String(i);
          option.textContent = s.group + " · " + s.actor;
          return option;
        })
      );
      selector.value = String(
        Math.max(
          0,
          next.findIndex((s) => id(s) === prev)
        )
      );
      selector.hidden = next.length < 2;
    }
    rows = next;
    if (!prevPending && next.some((s) => s.phase === "waiting"))
      selector.value = String(next.findIndex((s) => s.phase === "waiting"));
    render();
  };
  function refresh() {
    if (loading || !visible || document.hidden) return;
    loading = true;
    const script = document.createElement("script");
    const rev = ++version;
    const tidy = () => {
      script.remove();
      if (rev === version) loading = false;
    };
    const timer = setTimeout(tidy, 4500);
    script.onload = () => {
      clearTimeout(timer);
      tidy();
    };
    script.onerror = (e) => {
      e.preventDefault();
      clearTimeout(timer);
      retryAt = Date.now() + 30000;
      tidy();
      render();
    };
    script.src = "preview-state.js?t=" + Date.now();
    document.head.appendChild(script);
  }
  open.onclick = async () => {
    const s = active();
    const url = "http://127.0.0.1:8848/ui/" + (s ? "?group=" + encodeURIComponent(s.group) : "");
    try {
      if (window.magpie?.open) await window.magpie.open(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      signal.textContent = "请在 CCCC 对应小组确认";
    }
  };
  selector.addEventListener("change", render);
  test.addEventListener("input", demo);
  window.magpie?.onVisibility?.((v) => {
    visible = v;
    refresh();
  });
  document.addEventListener("visibilitychange", refresh);
  document.getElementById("reload")?.addEventListener("click", refresh);
  render();
  refresh();
  setInterval(() => {
    if (Date.now() >= retryAt) refresh();
  }, 1200);
})();
