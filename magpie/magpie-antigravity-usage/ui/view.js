const byId = id => document.getElementById(id);
const fmt = t => new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(t);

function el(parent, tag, txt = "", cls = "") {
  const node = document.createElement(tag);
  node.textContent = txt;
  node.className = cls;
  parent.append(node);
  return node;
}

const bucketLabels = { "5h": "5 小时剩余", weekly: "每周剩余" };

function renderBucket(card, label, pct, reset) {
  const row = el(card, "div", "", "row");
  el(row, "span", label);
  el(row, "b", Number.isFinite(pct) ? pct + "%" : "—");
  const bar = el(el(card, "div", "", "track"), "i");
  bar.style.width = (Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0) + "%";
  if (Number.isFinite(pct) && pct < 15) bar.style.background = "#df7340";
  el(
    card,
    "small",
    !Number.isFinite(pct)
      ? "官方未返回额度"
      : !reset
        ? "官方未提供重置时间"
        : reset <= Date.now()
          ? "已到重置时间，等待同步"
          : "重置于 " + fmt(reset),
  );
}

function render() {
  const data = window.usageSnapshot || {};
  const root = byId("groups");
  root.replaceChildren();
  byId("stamp").textContent = data.at ? "上次同步 " + fmt(data.at) + " · 本机时间" : "尚未同步";
  const stale = data.at && Date.now() - data.at > 20 * 60 * 1000;
  byId("warning").textContent = data.failed
    ? "本次查询失败，请检查官方 agy CLI 登录状态。已有数据为上次快照。"
    : !data.at
      ? "等待官方 agy CLI 返回额度。"
      : stale
        ? "快照超过 20 分钟，请确认插件正在运行。"
        : "";

  if (Array.isArray(data.groups) && data.groups.length > 0) {
    for (const group of data.groups) {
      const card = el(root, "section");
      el(card, "h2", group.name || "订阅额度");
      for (const bucket of group.buckets || []) {
        const label = bucketLabels[bucket.window] || bucket.name || bucket.id || "剩余额度";
        renderBucket(card, label, bucket.percent, bucket.reset);
      }
    }
    return;
  }

  for (const [id, title] of [["gemini", "Gemini"], ["3p", "Claude 与 GPT"]]) {
    const card = el(root, "section");
    el(card, "h2", title);
    for (const [key, label] of [["5h", "5 小时剩余"], ["weekly", "每周剩余"]]) {
      const val = data.values?.[id + "-" + key];
      const [pct, reset] = val || [];
      renderBucket(card, label, pct, reset);
    }
  }
}

function reload() {
  const s = document.createElement("script");
  s.src = "snapshot.js?v=" + Date.now();
  s.onload = () => { s.remove(); render(); };
  s.onerror = () => { s.remove(); byId("warning").textContent = "无法读取本机快照，请重新打开此页。"; };
  document.head.append(s);
}

render();
byId("reload").onclick = reload;
window.magpie?.onVisibility?.(visible => { if (visible) reload(); });
setInterval(() => {
  if (document.visibilityState !== "hidden" && window.magpie?.visible !== false) reload();
}, 60_000);
