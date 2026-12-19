"use strict";

const QUOTA_PER_USD = 500000;
const STORAGE = "flashapi.session";
const get = (id) => document.getElementById(id);
const notice = (text) => { const target = get("notice"); if (target) target.textContent = text; };
let session;
let state = { status: null, overview: null, keys: [] };
let pollTimer;

const VIEW_TITLES = {
  overview: "Overview",
  keys: "API keys",
  usage: "Usage",
  billing: "Wallet and payments",
  models: "Models and pricing",
};

const usd = (value, digits = 6) => {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return "—";
  return "$" + number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: digits });
};
const kes = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? "KES " + number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
};
const integer = (value) => Number(value ?? 0).toLocaleString();
const when = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
};

async function json(path, body, identity = session, method) {
  const headers = { Accept: "application/json" };
  if (identity && identity.token) {
    headers.Authorization = "Bearer " + identity.token;
    headers["New-Api-User"] = String(identity.user);
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const options = { headers, method: method || (body === undefined ? "GET" : "POST") };
  if (body !== undefined) options.body = JSON.stringify(body);
  const response = await fetch(path, options);
  let data;
  try { data = await response.json(); } catch (_error) { data = {}; }
  if (!response.ok || data.success === false) {
    throw new Error(data.error?.message || data.message || "The request failed.");
  }
  return data;
}

function table(target, headings, rows, empty = "No records yet.") {
  if (!target) return;
  if (!rows.length) {
    const message = document.createElement("p");
    message.className = "empty";
    message.textContent = empty;
    target.replaceChildren(message);
    return;
  }
  const grid = document.createElement("table");
  const head = grid.createTHead().insertRow();
  for (const heading of headings) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = heading;
    head.append(th);
  }
  const tbody = grid.createTBody();
  for (const values of rows) {
    const row = tbody.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (value instanceof HTMLElement) cell.append(value);
      else cell.textContent = value ?? "—";
    }
  }
  const wrap = document.createElement("div");
  wrap.className = "table-scroll";
  wrap.append(grid);
  target.replaceChildren(wrap);
}

function button(text, action, className = "small") {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = text;
  control.className = className;
  control.addEventListener("click", () => run(control, action));
  return control;
}

function badge(text, kind) {
  const span = document.createElement("span");
  span.className = "badge" + (kind ? " " + kind : "");
  span.textContent = text;
  return span;
}

function copy(value, label = "Copy") {
  return button(label, async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else throw new Error("Clipboard unavailable");
    } catch (_error) {
      const area = document.createElement("textarea");
      area.value = value;
      area.className = "offscreen";
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    notice("Copied to clipboard.");
  }, "ghost small");
}

function saveSession() {
  try { sessionStorage.setItem(STORAGE, JSON.stringify(session)); } catch (_error) { /* storage unavailable */ }
}

function clearSession() {
  try { sessionStorage.removeItem(STORAGE); } catch (_error) { /* storage unavailable */ }
  session = undefined;
}

function clearPoll() {
  clearTimeout(pollTimer);
  pollTimer = undefined;
}

function signOut(redirect = true) {
  clearPoll();
  clearSession();
  if (redirect) location.replace("/flashapi/login?signedout=1");
}

async function run(trigger, action) {
  notice("");
  if (trigger) trigger.disabled = true;
  try { await action(); } catch (error) { notice(error.message); }
  finally { if (trigger) trigger.disabled = false; }
}

function onForm(id, action) {
  const form = get(id);
  if (!form) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    return run(event.submitter, () => action(values, form));
  });
}

function showView(name) {
  if (!VIEW_TITLES[name]) name = "overview";
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.view === name);
  });
  document.querySelectorAll(".view").forEach((section) => {
    section.hidden = section.id !== "view-" + name;
  });
  try { history.replaceState(null, "", "#" + name); } catch (_error) { /* history unavailable */ }
}

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => showView(item.dataset.view));
});
document.querySelectorAll("[data-goto]").forEach((control) => {
  control.addEventListener("click", () => showView(control.dataset.goto));
});

const ORDER_STATES = {
  pending: ["Awaiting payment", "warn"],
  initiating: ["Prompt sending", "warn"],
  review: ["Awaiting confirmation", "warn"],
  verified: ["Verified", "ok"],
  credited: ["Credited", "ok"],
  failed: ["Failed", "bad"],
  refunded: ["Refunded", "warn"],
};

function orderHelp(method) {
  if (method === "simulated") return "Simulated order created for testing. An operator verifies and credits it; this page refreshes while orders await confirmation.";
  if (method === "daraja") return "Enter the Safaricom number and request the M-Pesa prompt. The order stays in review until Safaricom confirms the payment.";
  return "Complete the M-Pesa payment using the order ID as reference, keep the receipt, and the operator credits the wallet after verification.";
}

function kpi(label, value, detail, accent = false) {
  const card = document.createElement("article");
  card.className = "kpi";
  const name = document.createElement("span");
  name.className = "label";
  name.textContent = label;
  const strong = document.createElement("strong");
  strong.textContent = value;
  if (accent) strong.className = "accent";
  card.append(name, strong);
  if (detail) {
    const small = document.createElement("small");
    small.textContent = detail;
    card.append(small);
  }
  return card;
}

function renderAccount(status, overview) {
  const balance = overview.balance;
  get("account-name").textContent = overview.username || status.username || "Customer";
  get("balance-usd").textContent = usd(balance.usd);
  get("balance-kes").textContent = balance.kes === null || balance.kes === undefined
    ? "Rate not configured"
    : "≈ " + kes(balance.kes);
  get("rate-note").textContent = balance.kes_per_usd === null || balance.kes_per_usd === undefined
    ? ""
    : "Deposits are quoted at " + Number(balance.kes_per_usd).toLocaleString() + " KES per USD.";

  const month = overview.usage.windows["30d"];
  const today = overview.usage.windows["24h"];
  const tokens = Number(month.input_tokens) + Number(month.output_tokens);
  const activeKeys = state.keys.filter((key) => key.status === 1).length;
  get("metrics").replaceChildren(
    kpi("Wallet balance", usd(balance.usd), balance.kes === null || balance.kes === undefined ? "Prepaid USD credit" : "≈ " + kes(balance.kes), true),
    kpi("Requests · 24 hours", integer(today.requests), "Wallet debit " + usd(today.spend_usd)),
    kpi("Requests · 30 days", integer(month.requests), integer(month.measured_requests) + " with measured tokens"),
    kpi("Usage · 30 days", usd(month.spend_usd), "Input " + integer(month.input_tokens) + " · Output " + integer(month.output_tokens)),
    kpi("Tokens · 30 days", integer(tokens), "Cached input " + integer(month.cached_tokens)),
    kpi("API keys", integer(state.keys.length), integer(activeKeys) + " active"),
  );
}

function renderOrders(status) {
  table(get("orders"), ["Order", "Method", "KES", "Wallet credit", "Status", "Receipt", "Created"],
    (status.orders || []).map((order) => {
      const stateInfo = ORDER_STATES[order.state] || [order.state, ""];
      const method = { simulated: "Simulated", daraja: "M-Pesa prompt", manual: "Manual M-Pesa" }[order.method] || order.method;
      return [
        order.order_id,
        method,
        kes(Number(order.kes_minor) / 100),
        usd(order.wallet_units, 2),
        badge(stateInfo[0], stateInfo[1]),
        order.receipt || "—",
        when(order.created_at),
      ];
    }), "No payment orders yet.");
}

function renderCatalog(overview) {
  const catalog = overview.catalog || [];
  const rate = overview.balance.kes_per_usd;
  get("catalog-note").textContent = rate === null || rate === undefined
    ? "Prices are USD per 1 million tokens."
    : "Prices are USD per 1 million tokens. KES estimates use " + Number(rate).toLocaleString() + " KES/USD.";
  table(get("catalog"), ["Model", "Name", "Input / 1M", "Cached input / 1M", "Output / 1M", "Actions"],
    catalog.map((model) => {
      const actions = document.createElement("div");
      actions.className = "row-actions";
      actions.append(copy(model.model, "Copy ID"));
      return [
        model.model,
        model.display_name + (model.simulated ? " · simulated" : ""),
        usd(model.input, 8),
        usd(model.cached, 8),
        usd(model.output, 8),
        actions,
      ];
    }), "No models are published yet.");
  renderKeyModels(catalog);
}

function renderKeyModels(catalog) {
  const target = get("key-models");
  const chosen = new Set([...target.querySelectorAll("input:checked")].map((input) => input.value));
  if (!catalog.length) {
    target.textContent = "No models are published yet.";
    return;
  }
  target.replaceChildren(...catalog.map((model) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "models";
    input.value = model.model;
    input.checked = chosen.has(model.model);
    const text = document.createElement("span");
    text.textContent = model.model;
    label.append(input, text);
    return label;
  }));
}

function keyState(key) {
  const states = { 1: ["Active", "ok"], 2: ["Disabled", "warn"], 3: ["Expired", "bad"], 4: ["Exhausted", "bad"] };
  if (states[key.status]) return states[key.status];
  if (key.expired_time > 0 && key.expired_time * 1000 < Date.now()) return ["Expired", "bad"];
  if (!key.unlimited_quota && key.remain_quota <= 0) return ["Exhausted", "bad"];
  return ["Status " + key.status, ""];
}

function keyExpiry(key) {
  if (!key.expired_time || key.expired_time < 0) return "Never";
  const date = new Date(key.expired_time * 1000);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function renderKeys() {
  table(get("keys"), ["Name", "Status", "Remaining", "Used", "Expires", "Models", "Actions"],
    state.keys.map((key) => {
      const stateInfo = keyState(key);
      const actions = document.createElement("div");
      actions.className = "row-actions";
      actions.append(
        button("Reveal", () => revealKey(key.id, key.name)),
        button("Revoke", async () => {
          if (!window.confirm("Revoke API key \"" + key.name + "\"? Applications using it will stop working.")) return;
          await json("/flashapi/api/keys/" + key.id, undefined, session, "DELETE");
          await refreshAll();
          notice("API key revoked.");
        }, "danger small"),
      );
      return [
        key.name || "Unnamed key",
        badge(stateInfo[0], stateInfo[1]),
        key.unlimited_quota ? "Unlimited" : usd(key.remain_quota / QUOTA_PER_USD),
        usd(key.used_quota / QUOTA_PER_USD),
        keyExpiry(key),
        key.model_limits_enabled ? (key.model_limits || "None selected") : "All published models",
        actions,
      ];
    }), "No API keys yet. Create one above.");
}

function showRevealed(label, key) {
  const box = get("key-reveal");
  box.hidden = false;
  const title = document.createElement("p");
  title.textContent = "API key for " + label + " — copy it now";
  const code = document.createElement("code");
  code.className = "mono";
  code.textContent = key;
  const actions = document.createElement("div");
  actions.className = "row-actions";
  actions.append(copy(key, "Copy key"));
  box.replaceChildren(title, code, actions);
}

async function revealKey(id, name) {
  try {
    const result = await json("/flashapi/api/keys/" + id + "/reveal", {});
    showRevealed(name || ("key #" + id), result.key);
    notice("API key revealed.");
  } catch (error) {
    notice(error.message);
  }
}

function outcomeBadge(outcome) {
  const labels = {
    measured: ["Measured", "ok"],
    pending: ["Pending", "warn"],
    "usage-missing": ["Usage missing", "warn"],
    "upstream-error": ["Upstream error", "bad"],
  };
  if (!outcome) return badge("Unrecorded", "");
  const info = labels[outcome] || [outcome, ""];
  return badge(info[0], info[1]);
}

function renderUsage(overview) {
  const usage = overview.usage;
  const windows = [["24h", "Last 24 hours"], ["7d", "Last 7 days"], ["30d", "Last 30 days"]];
  table(get("usage-summary"), ["Window", "Requests", "Measured tokens", "Wallet debit USD", "Input tokens", "Cached tokens", "Output tokens"],
    windows.map(([key, label]) => {
      const row = usage.windows[key];
      return [
        label,
        integer(row.requests),
        integer(row.measured_requests),
        usd(row.spend_usd),
        integer(row.input_tokens),
        integer(row.cached_tokens),
        integer(row.output_tokens),
      ];
    }));
  table(get("usage-models"), ["Model", "Requests", "Wallet debit USD", "Input tokens", "Cached tokens", "Output tokens"],
    usage.models.map((row) => [
      row.model,
      integer(row.requests),
      usd(row.spend_usd),
      integer(row.input_tokens),
      integer(row.cached_tokens),
      integer(row.output_tokens),
    ]), "No model usage recorded in the last 30 days.");
  const names = new Map(state.keys.map((key) => [key.id, key.name]));
  table(get("usage-recent"), ["Time", "Model", "Key", "Wallet debit USD", "Input", "Cached", "Output", "Outcome"],
    usage.recent.map((row) => [
      when(row.created_at),
      row.model,
      row.token_id === null || row.token_id === undefined ? "—" : (names.get(row.token_id) || "Key #" + row.token_id),
      usd(row.spend_usd),
      row.input_tokens === null || row.input_tokens === undefined ? "—" : integer(row.input_tokens),
      row.cached_tokens === null || row.cached_tokens === undefined ? "—" : integer(row.cached_tokens),
      row.output_tokens === null || row.output_tokens === undefined ? "—" : integer(row.output_tokens),
      outcomeBadge(row.outcome),
    ]), "No requests recorded yet.");
}

function schedulePoll() {
  clearPoll();
  if (!session) return;
  const waiting = (state.status.orders || []).some((order) => order.state === "pending"
    || order.state === "initiating" || order.state === "review");
  if (!waiting) return;
  pollTimer = setTimeout(async () => {
    try { await refreshAll(); } catch (_error) { /* keep the current view */ }
  }, 15000);
}

async function refreshAll() {
  const status = await json("/flashapi/api/status");
  if (status.admin) {
    location.replace("/flashapi/admin");
    return;
  }
  const [overview, keyData] = await Promise.all([
    json("/flashapi/api/portal"),
    json("/flashapi/api/keys"),
  ]);
  state.status = status;
  state.overview = overview;
  state.keys = keyData.items || [];
  renderAccount(status, overview);
  renderOrders(status);
  renderCatalog(overview);
  renderKeys();
  renderUsage(overview);
  schedulePoll();
}

get("refresh").addEventListener("click", () => run(get("refresh"), async () => {
  await refreshAll();
  notice("Console refreshed.");
}));

get("sign-out").addEventListener("click", () => run(get("sign-out"), async () => {
  try { await json("/api/user/auth/logout", {}); }
  finally { signOut(true); }
}));

onForm("purchase", async (values) => {
  values.units = Number(values.units);
  const order = await json("/flashapi/api/orders", values);
  get("initiate").elements.order_id.value = order.order_id;
  get("order-help").textContent = orderHelp(values.method);
  await refreshAll();
  notice("Order created for " + kes(order.kes_minor / 100) + ".");
});
get("purchase").elements.method.addEventListener("change", (event) => {
  get("order-help").textContent = orderHelp(event.target.value);
});

onForm("initiate", async ({ order_id, mobile }, form) => {
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/initiate", { mobile });
  form.elements.mobile.value = "";
  await refreshAll();
  notice("Check the chosen Safaricom number for the STK prompt.");
});

const keyForm = get("key-create");
keyForm.elements.unlimited_quota.addEventListener("change", () => {
  keyForm.elements.limit_usd.disabled = keyForm.elements.unlimited_quota.checked;
});
keyForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(keyForm);
  const models = [...keyForm.querySelectorAll('input[name="models"]:checked')].map((input) => input.value);
  const expires = data.get("expires_in_days");
  const payload = {
    name: String(data.get("name") || "").trim(),
    unlimited_quota: data.get("unlimited_quota") === "on",
    limit_usd: String(data.get("limit_usd") ?? "0"),
    expires_in_days: expires ? Number(expires) : 0,
    models,
  };
  return run(event.submitter, async () => {
    const created = await json("/flashapi/api/keys", payload);
    keyForm.elements.name.value = "";
    keyForm.elements.expires_in_days.value = "";
    keyForm.elements.limit_usd.value = "5";
    keyForm.elements.unlimited_quota.checked = false;
    keyForm.elements.limit_usd.disabled = false;
    await refreshAll();
    notice("API key \"" + created.name + "\" created.");
    await revealKey(created.id, created.name);
  });
});

async function start() {
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(STORAGE) || "null"); } catch (_error) { saved = null; }
  if (!saved || typeof saved.token !== "string" || !Number.isInteger(saved.user)) {
    location.replace("/flashapi/login?next=" + encodeURIComponent(location.pathname));
    return;
  }
  session = saved;
  const hash = location.hash.replace(/^#/, "");
  showView(VIEW_TITLES[hash] ? hash : "overview");
  try {
    await refreshAll();
  } catch (error) {
    notice(error.message);
  }
}

start();
