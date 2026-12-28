(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const fmt = n => n.toLocaleString("zh-CN");
  const percent = (n, total) => total ? (100 * n / total).toFixed(1) + "%" : "—";
  const state = { mode: "actor", period: "0", expanded: new Set() };
  const sumFields = [
    "requests", "input", "output", "read", "write", "reasoning", "cost", "priced",
    "unpriced", "credits", "creditCount", "down", "plain", "plainCount",
    "downCount", "duration", "timed",
  ];

  function short(n) {
    if (n < 1000) return fmt(n);
    const [scale, unit] = n >= 1e9 ? [1e9, "B"] : n >= 1e6 ? [1e6, "M"] : [1000, "K"];
    return Number((n / scale).toFixed(2)) + unit;
  }

  function money(a) {
    if (!a.priced) return "—";
    const value = a.cost / 1e6;
    return "$" + value.toFixed(value > 0 && value < 0.1 ? 4 : 2);
  }

  function bytes(n) {
    if (!n) return "—";
    const unit = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
    return Number((n / 1024 ** unit).toFixed(2)) + " " + ["B","KiB","MiB","GiB","TiB"][unit];
  }

  function node(parent, tag, text = "", cls = "") {
    const child = document.createElement(tag);
    child.textContent = text;
    child.className = cls;
    parent.append(child);
    return child;
  }

  function totals(rows) {
    const a = Object.fromEntries(sumFields.map(field => [field, 0]));
    a.codes = new Map();
    a.sessions = new Set(rows.map(r => r.session)).size;
    a.peak = a.native = a.errors = a.http = 0;
    for (const row of rows) {
      for (const field of sumFields) a[field] += row[field] ?? 0;
      if (row.last && (!a.last || row.last.at > a.last.at)) a.last = row.last;
      a.peak = Math.max(a.peak, row.peak);
      if (row.source === "native") a.native += row.requests;
      for (const [code, count] of Object.entries(row.codes)) {
        a.codes.set(code, (a.codes.get(code) || 0) + count);
        if (+code > 0) a.http += count;
        if (+code >= 400) a.errors += count;
      }
    }
    a.context = a.input + a.read + a.write;
    a.total = a.context + a.output;
    a.cacheRate = percent(a.read, a.context);
    a.gateway = a.requests - a.native;
    return a;
  }

  function groupBy(rows, field) {
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r[field])) groups.set(r[field], []);
      groups.get(r[field]).push(r);
    }
    return groups;
  }

  function overview(a) {
    const root = el("cards");
    root.replaceChildren();
    const card = (title, value, desc, exact) => {
      const box = node(root, "div", "", "card");
      node(box, "span", title, "caption");
      node(box, "strong", value).title = exact;
      node(box, "small", desc);
    };
    card("费用估算 · USD", money(a),
      fmt(a.priced) + " 条有报价" + (a.unpriced ? " · " + a.unpriced + " 条用量缺价" : ""),
      "Magpie 估算 $" + (a.cost / 1e6).toFixed(6));
    card("总 Token", short(a.total), "缓存命中 " + a.cacheRate, fmt(a.total));
    card("请求记录", fmt(a.requests), "网关 " + fmt(a.gateway) + " · 原生 " + fmt(a.native),
      "已记录 HTTP 状态 " + fmt(a.http) + " 条");
    card("累计请求体大小", bytes(a.plain), "有大小记录 " + fmt(a.plainCount) + " 条", fmt(a.plain) + " B");

    const summary = el("summary");
    summary.replaceChildren();
    const fields = [["会话", a.sessions], ["输入", short(a.context)], ["输出", short(a.output)],
      ["推理", short(a.reasoning)], ["HTTP 错误", fmt(a.errors)], ["下行", bytes(a.down)]];
    if (a.creditCount) fields.push(["订阅积分", fmt(a.credits / 1e6)]);
    for (const [label, value] of fields) node(node(summary, "span", label + " "), "b", value);
  }

  function details(parent, rows, a, group) {
    const panel = node(parent, "div", "", "detail");
    const grid = node(panel, "dl");
    const measures = [
      ["请求记录", fmt(a.requests)], ["会话数", fmt(a.sessions)], ["总 Token", fmt(a.total)],
      ["未缓存输入", fmt(a.input)], ["缓存读取", fmt(a.read)], ["缓存写入", fmt(a.write)],
      ["输出", fmt(a.output)], ["其中推理", fmt(a.reasoning)], ["单次输入峰值", fmt(a.peak)],
      ["累计请求体大小", bytes(a.plain)], ["下行", bytes(a.down)],
      ["平均耗时", a.timed ? (a.duration / a.timed / 1000).toFixed(2) + " 秒" : "—"],
      ["费用估算", a.priced ? "$" + (a.cost / 1e6).toFixed(6) : "—"],
      ["订阅积分", a.creditCount ? fmt(a.credits / 1e6) : "—"],
    ];
    for (const [label, value] of measures) {
      const metric = node(grid, "div");
      node(metric, "dt", label);
      node(metric, "dd", value);
    }
    if (a.last) {
      const time = new Date(a.last.at).toLocaleString("zh-CN", { hour12: false });
      const recent = node(panel, "p", "最近一次用量 · " + time + " · 上下文输入 " +
        fmt(a.last.input) + " tokens · 请求体大小 " + bytes(a.last.body));
      if (a.last.body) recent.title = fmt(a.last.body) + " B";
    }
    const field = state.mode === "model" ? "actor" : "model";
    const children = Array.from(groupBy(rows, field), ([name, entries]) => ({
      name, entries, usage: totals(entries),
    })).sort((x, y) => y.usage.total - x.usage.total);
    for (const { name, usage, entries } of children) {
      const line = node(panel, "div", "", "subrow");
      const label = field === "model" ? name : (group.members[name] || name);
      const route = new Set(entries.filter(r => !r.model.endsWith("/" + r.served) && r.model !== r.served).map(r => r.served));
      node(line, "span", label + (route.size ? " → " + [...route].join("、") : ""));
      node(line, "span", fmt(usage.requests) + " 次 · " + fmt(usage.total) + " tokens · " + money(usage));
    }
    const codes = [...a.codes].sort().map(([status, n]) => (status === "0" ? "未记录状态" : "HTTP " + status) + " × " + fmt(n));
    node(panel, "p", codes.join("　"));
    node(panel, "p", "含请求体大小 " + fmt(a.plainCount) + " 条 · 含下行字节 " + fmt(a.downCount) +
      " 条 · 有报价 " + fmt(a.priced) + " 条 · 缺少报价的用量 " + fmt(a.unpriced) + " 条");
  }

  function breakdown(group, rows) {
    const root = el("rows");
    root.replaceChildren();
    if (!rows.length) {
      node(root, "p", "所选范围内暂无可归属的用量记录", "empty");
      return;
    }
    const grouped = groupBy(rows, state.mode);
    if (state.mode === "actor" && !el("member").value) {
      for (const id of Object.keys(group.members)) if (!grouped.has(id)) grouped.set(id, []);
    }
    const order = el("order").value;
    const parts = Array.from(grouped, ([key, entries]) => ({ key, entries, a: totals(entries) }));
    parts.sort((x, y) => state.mode === "day" ? y.key.localeCompare(x.key) : y.a[order] - x.a[order]);
    const maximum = parts.reduce((n, row) => Math.max(n, row.a[order]), 0);
    const heading = node(root, "div", "", "colheads");
    for (const title of [{ actor: "成员", model: "请求模型", day: "日期" }[state.mode],
      "请求", "总 Token", "输入", "输出", "累计请求体", "费用估算"]) node(heading, "span", title);

    for (const { key, entries, a } of parts) {
      const button = node(root, "button", "", "entry");
      button.type = "button";
      button.setAttribute("aria-expanded", String(state.expanded.has(key)));
      const label = node(node(button, "span", "", "name"), "span");
      const display = state.mode === "actor" ? group.members[key] || key : key;
      node(label, "strong", display).title = display;
      const count = new Set(entries.map(r => r.actor)).size;
      node(label, "small", (state.mode === "actor" ? key : count + " 名成员") +
        (a.requests ? " · " + a.sessions + " 个会话" : " · 暂无记录"));
      const cell = (value, exact) => {
        const box = node(button, "span");
        node(box, "strong", value).title = exact;
        return box;
      };
      const requests = cell(fmt(a.requests), "请求 " + fmt(a.requests));
      if (a.errors) node(requests, "small", a.errors + " 次错误", "alert");
      const total = cell(short(a.total), fmt(a.total) + " tokens");
      node(total, "small", a.cacheRate === "—" ? "—" : "命中 " + a.cacheRate);
      cell(short(a.context), fmt(a.context) + " tokens");
      cell(short(a.output), fmt(a.output) + " tokens");
      cell(bytes(a.plain), fmt(a.plain) + " B");
      const cost = cell(money(a), a.priced ? "$" + (a.cost / 1e6).toFixed(6) : "缺少报价");
      cost.className = "cost";
      if (maximum && state.mode !== "day") {
        const column = { requests: 1, total: 2, plain: 5, cost: 6 }[order];
        const track = node(button.children[column], "span", "", "bar");
        node(track, "i").style.width = (100 * a[order] / maximum) + "%";
      }
      if (state.expanded.has(key)) details(root, entries, a, group);
      button.onclick = () => {
        if (state.expanded.has(key)) state.expanded.delete(key);
        else state.expanded.add(key);
        breakdown(group, rows);
        root.querySelectorAll("button.entry")[parts.findIndex(p => p.key === key)]?.focus({ preventScroll: true });
      };
    }
  }

  function choices(select, options) {
    const current = select.value;
    select.replaceChildren();
    for (const [id, label] of options) node(select, "option", label).value = id;
    select.value = options.some(([id]) => id === current) ? current : (options[0]?.[0] ?? "");
  }

  function localDay(date) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0")].join("-");
  }

  function recentDays(days) {
    const now = new Date();
    const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
    return [localDay(first), localDay(now)];
  }

  function selectPeriod(value) {
    const custom = value === "custom";
    el("date-range").hidden = !custom;
    if (custom && !el("date-start").value && !el("date-end").value) {
      const [start, end] = recentDays(Number(state.period) || 7);
      el("date-start").value = start;
      el("date-end").value = end;
    }
    state.period = value;
  }

  function dateRange() {
    if (state.period === "0") return [];
    if (state.period !== "custom") return recentDays(Number(state.period));
    const start = el("date-start");
    const end = el("date-end");
    let error = "";
    if (!start.validity.valid || !end.validity.valid) error = "请填写完整的开始和结束日期。";
    else if (start.valueAsNumber > end.valueAsNumber) error = "开始日期不能晚于结束日期。";
    el("date-error").textContent = error;
    start.setAttribute("aria-invalid", String(Boolean(error)));
    end.setAttribute("aria-invalid", String(Boolean(error)));
    return error ? null : [start.value, end.value];
  }

  function render() {
    const data = window.ccccUsage;
    const range = dateRange();
    el("cards").hidden = el("report").hidden = !data || !range;
    if (!data) {
      el("warning").textContent = "等待 Magpie 插件首次同步。";
      return;
    }
    const synced = "同步于 " + new Date(data.at).toLocaleString("zh-CN", { hour12: false });
    if (!range) {
      el("stamp").textContent = synced;
      el("warning").textContent = "";
      return;
    }
    const group = data.groups.find(g => g.id === el("group").value);
    const [start, end] = range;
    const member = el("member").value;
    const source = el("source").value;
    const rows = (group?.rows || []).filter(row =>
      (!start || (row.day >= start && row.day <= end)) &&
      (!member || member === row.actor) && (!source || source === row.source));
    const dates = start ? range : rows.map(row => row.day).sort();
    const period = dates[0] === dates.at(-1) ? dates[0] : dates[0] + " 至 " + dates.at(-1);
    el("stamp").textContent = period ? period + " · " + synced : synced;
    const warnings = [];
    if (Date.now() - data.at > 420000) warnings.push("快照已超过 7 分钟，检查插件是否运行。");
    if (data.incomplete) warnings.push(data.incomplete + " 个会话文件读取不完整，等待下次同步。");
    if (!group) warnings.push("尚未发现 CCCC 工作组。");
    el("warning").textContent = warnings.join(" ");
    el("order").hidden = state.mode === "day";
    overview(totals(rows));
    breakdown(group, rows);
  }

  function applySnapshot() {
    const groups = window.ccccUsage?.groups || [];
    choices(el("group"), groups.map(g => [g.id, "小组 " + g.name + " · " + g.id]));
    const current = groups.find(g => g.id === el("group").value);
    choices(el("member"), [["", "全部成员"], ...Object.entries(current?.members || {})]);
    render();
  }

  for (const id of ["mode", "period"]) {
    const buttons = el(id).querySelectorAll("button");
    for (const b of buttons) b.onclick = () => {
      for (const item of buttons) item.setAttribute("aria-pressed", String(item === b));
      if (id === "mode") state.mode = b.dataset.value;
      else selectPeriod(b.dataset.value);
      state.expanded.clear();
      render();
    };
  }
  for (const id of ["date-start", "date-end"]) {
    el(id).oninput = () => {
      state.expanded.clear();
      render();
    };
  }
  el("group").onchange = () => {
    state.expanded.clear();
    el("member").value = "";
    applySnapshot();
  };
  for (const id of ["member","source","order"]) el(id).onchange = render;
  function reload() {
    if (el("reload").disabled) return;
    el("reload").disabled = true;
    const script = document.createElement("script");
    script.src = "snapshot.js?v=" + Date.now();
    script.onload = () => {
      script.remove();
      el("reload").disabled = false;
      applySnapshot();
    };
    script.onerror = () => {
      script.remove();
      el("reload").disabled = false;
      el("warning").textContent = "暂时无法重读本机统计，保留最近一次结果。";
    };
    document.head.append(script);
  }
  el("reload").onclick = reload;
  window.magpie?.onVisibility?.(visible => { if (visible) reload(); });
  setInterval(() => {
    if (!document.hidden && window.magpie?.visible !== false) reload();
  }, 60000);
  applySnapshot();
})();
