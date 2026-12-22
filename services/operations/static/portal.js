"use strict";

const QUOTA_PER_USD = 500000;
const STORAGE = "flashapi.session";
const get = (id) => document.getElementById(id);
const notice = (text) => { const target = get("notice"); if (target) target.textContent = text; };
let session;
let state = {
  status: null, overview: null, keys: [], profile: null, referrals: null,
  limits: null, grants: [], gpu: [], security: null,
  chat: [], chatUsage: "",
};
let pollTimer;

const VIEW_TITLES = {
  overview: "Overview",
  keys: "API Keys",
  models: "Models",
  billing: "Credits & Wallet",
  chat: "Chat",
  limits: "Limits",
  usage: "Usage Analytics",
  referrals: "Referrals",
  grants: "Creator Grants",
  gpu: "Dedicated GPU",
  profile: "Profile",
  "billing-settings": "Credits & Billing",
  security: "Security",
};

const usd = (value, digits = 6) => {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return "—";
  return "$" + number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: digits });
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

async function writeClipboard(value) {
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
}

function copy(value, label = "Copy") {
  return button(label, async () => {
    await writeClipboard(value);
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

get("model-select")?.addEventListener("change", (event) => {
  selectedModel = event.target.value;
  renderModelChoice(state.overview?.catalog || []);
});

get("model-copy")?.addEventListener("click", async () => {
  if (!selectedModel) return;
  await writeClipboard(selectedModel);
  notice("Copied model ID " + selectedModel + ".");
});

get("model-use")?.addEventListener("click", () => {
  if (!selectedModel) return;
  const input = [...(get("key-models")?.querySelectorAll('input[name="models"]') || [])]
    .find((item) => item.value === selectedModel);
  if (input) input.checked = true;
  showView("keys");
  get("key-create")?.elements.name.focus();
  notice("Selected " + selectedModel + " for the new API key.");
});

function setKeyModels(mode) {
  const inputs = get("key-models")?.querySelectorAll('input[name="models"]') || [];
  inputs.forEach((input) => {
    input.checked = mode === "all" ? true : mode === "clear" ? false : input.dataset.category === "uncensored";
  });
}

get("model-all")?.addEventListener("click", () => setKeyModels("all"));
get("model-clear")?.addEventListener("click", () => setKeyModels("clear"));
get("model-uncensored")?.addEventListener("click", () => setKeyModels("uncensored"));

const ORDER_STATES = {
  pending: ["Awaiting payment", "warn"],
  initiating: ["Prompt sending", "warn"],
  review: ["Awaiting confirmation", "warn"],
  verified: ["Verified", "ok"],
  credited: ["Credited", "ok"],
  failed: ["Failed", "bad"],
  refunded: ["Refunded", "warn"],
};

let selectedPackage = 1;
let selectedMethod = "stripe";
let selectedModel = "";

const CATEGORY_LABELS = { uncensored: "Uncensored", standard: "Standard", simulated: "Simulated" };
const CATEGORY_ORDER = ["uncensored", "standard", "simulated"];

function modelCategory(model) {
  if (model && CATEGORY_LABELS[model.category]) return model.category;
  return model && model.simulated ? "simulated" : "standard";
}

function categoryBadge(model) {
  const category = modelCategory(model);
  return badge(CATEGORY_LABELS[category], category === "uncensored" ? "ok" : category === "simulated" ? "warn" : "");
}

function renderModelChoice(catalog) {
  const choice = get("model-choice");
  if (!choice) return;
  const model = catalog.find((item) => item.model === selectedModel);
  if (!model) {
    choice.replaceChildren();
    return;
  }
  const title = document.createElement("strong");
  title.textContent = model.model;
  const name = document.createElement("p");
  name.textContent = model.display_name;
  const prices = document.createElement("small");
  prices.textContent = "Input " + usd(model.input, 8) + " · Cached " + usd(model.cached, 8)
    + " · Output " + usd(model.output, 8) + " per 1M tokens";
  choice.replaceChildren(title, categoryBadge(model), name, prices);
}

function renderModelSelector(catalog) {
  const select = get("model-select");
  if (!select) return;
  const available = catalog.map((model) => model.model);
  if (!available.includes(selectedModel)) selectedModel = available[0] || "";
  const groups = new Map(CATEGORY_ORDER.map((category) => [category, []]));
  for (const model of catalog) groups.get(modelCategory(model)).push(model);
  const options = [];
  for (const category of CATEGORY_ORDER) {
    const models = groups.get(category);
    if (!models.length) continue;
    const group = document.createElement("optgroup");
    group.label = CATEGORY_LABELS[category] + " models";
    for (const model of models) {
      const option = document.createElement("option");
      option.value = model.model;
      option.textContent = model.model + " — " + model.display_name;
      group.append(option);
    }
    options.push(group);
  }
  select.replaceChildren(...options);
  select.value = selectedModel;
  renderModelChoice(catalog);
}

function renderCatalog(overview) {
  const catalog = overview.catalog || [];
  get("catalog-note").textContent = "Prices are USD per 1 million tokens. Select uncensored or standard models for your application.";
  table(get("catalog"), ["Model", "Category", "Name", "Input / 1M", "Cached input / 1M", "Output / 1M", "Actions"],
    catalog.map((model) => {
      const actions = document.createElement("div");
      actions.className = "row-actions";
      actions.append(
        button("Select", () => {
          selectedModel = model.model;
          renderModelSelector(catalog);
          notice("Selected " + model.model + ".");
        }, "ghost small"),
        copy(model.model, "Copy ID"),
      );
      return [
        model.model,
        categoryBadge(model),
        model.display_name + (model.simulated ? " · simulated" : ""),
        usd(model.input, 8),
        usd(model.cached, 8),
        usd(model.output, 8),
        actions,
      ];
    }), "No models are published yet.");
  renderModelSelector(catalog);
  renderKeyModels(catalog);
}

function renderKeyModels(catalog) {
  const target = get("key-models");
  if (!target) return;
  const chosen = new Set([...target.querySelectorAll("input:checked")].map((input) => input.value));
  if (!catalog.length) {
    target.textContent = "No models are published yet.";
    return;
  }
  const groups = new Map(CATEGORY_ORDER.map((category) => [category, []]));
  for (const model of catalog) groups.get(modelCategory(model)).push(model);
  const sections = [];
  for (const category of CATEGORY_ORDER) {
    const models = groups.get(category);
    if (!models.length) continue;
    const section = document.createElement("div");
    section.className = "model-group";
    section.dataset.category = category;
    const heading = document.createElement("h4");
    heading.textContent = category === "uncensored" ? "Uncensored models"
      : category === "standard" ? "Standard models" : "Simulated models";
    const checks = document.createElement("div");
    checks.className = "checks";
    for (const model of models) {
      const label = document.createElement("label");
      label.title = model.display_name;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = "models";
      input.value = model.model;
      input.dataset.category = category;
      input.checked = chosen.has(model.model);
      const text = document.createElement("span");
      text.textContent = model.model + " — " + model.display_name;
      label.append(input, text);
      checks.append(label);
    }
    section.append(heading, checks);
    sections.push(section);
  }
  target.replaceChildren(...sections);
}

function orderHelp(method) {
  if (method === "momo") return "Enter your MTM MoMo number and approve the PIN prompt on your phone. Your wallet is credited once the gateway confirms payment.";
  return "Simulated order created for testing. An operator verifies and credits it; this page refreshes while orders await confirmation.";
}

function methodLabel(method) {
  return { stripe: "Card (Stripe)", momo: "MTM MoMo", simulated: "Simulated (testing)", manual: "Legacy order" }[method] || "Legacy order";
}

function orderAmount(order) {
  const value = Number(order.amount_minor ?? 0) / 100;
  if (order.currency === "RWF") return "RWF " + Math.round(value).toLocaleString();
  return usd(order.currency === "USD" ? value : value / Number(order.legacy_rate || 1), 2);
}

function renderPackages() {
  const target = get("packages");
  if (!target) return;
  const status = state.status || {};
  const stripe = status.stripe || {};
  const momo = status.momo || {};
  const packages = Array.isArray(status.packages) && status.packages.length ? status.packages : [1, 5, 10, 25, 50, 100];
  if (!packages.includes(selectedPackage)) selectedPackage = packages[0];
  target.replaceChildren(...packages.map((units) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "package" + (units === selectedPackage ? " selected" : "");
    card.setAttribute("role", "radio");
    card.setAttribute("aria-checked", String(units === selectedPackage));
    const amount = document.createElement("strong");
    amount.textContent = "$" + units;
    const label = document.createElement("span");
    label.textContent = "USD credit";
    card.append(amount, label);
    card.addEventListener("click", () => {
      selectedPackage = units;
      renderPackages();
    });
    return card;
  }));
  const stripeReady = Boolean(stripe.enabled);
  const momoReady = Boolean(momo.enabled);
  const stripeChoice = get("choose-stripe");
  const momoChoice = get("choose-momo");
  if (stripeChoice) stripeChoice.hidden = !stripeReady;
  if (momoChoice) momoChoice.hidden = !momoReady;
  if (selectedMethod === "stripe" && !stripeReady) selectedMethod = momoReady ? "momo" : "";
  if (selectedMethod === "momo" && !momoReady) selectedMethod = stripeReady ? "stripe" : "";
  if (!selectedMethod) selectedMethod = stripeReady ? "stripe" : momoReady ? "momo" : "";
  for (const [name, control] of [["stripe", stripeChoice], ["momo", momoChoice]]) {
    if (!control) continue;
    const active = selectedMethod === name;
    control.classList.toggle("selected", active);
    control.setAttribute("aria-checked", String(active));
  }
  const stripePanel = get("stripe-pay-panel");
  if (stripePanel) stripePanel.hidden = selectedMethod !== "stripe" || !stripeReady;
  const pay = get("pay-card");
  if (pay) {
    pay.disabled = !stripeReady;
    pay.textContent = "Pay $" + selectedPackage + " with card";
  }
  const hint = get("pay-card-hint");
  if (hint) hint.textContent = stripeReady
    ? "Secure checkout by Stripe · any major card · instant credit"
    : "Card payments are not configured yet.";
  const momoPanel = get("momo-pay-panel");
  if (momoPanel) {
    momoPanel.hidden = selectedMethod !== "momo" || !momoReady;
    const momoHint = get("momo-hint");
    if (momoHint && momoReady) {
      const estimate = Math.ceil(Number(momo.rwf_per_usd || 0) * selectedPackage);
      momoHint.textContent = "Selected package: $" + selectedPackage + " USD credit ≈ RWF "
        + estimate.toLocaleString() + ". Enter your MTM MoMo number to receive a PIN prompt.";
    }
  }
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
  get("rate-note").textContent = "Pay by card (Stripe, USD) or MTM MoMo (RWF).";

  const month = overview.usage.windows["30d"];
  const today = overview.usage.windows["24h"];
  const tokens = Number(month.input_tokens) + Number(month.output_tokens);
  const activeKeys = state.keys.filter((key) => key.status === 1).length;
  get("metrics").replaceChildren(
    kpi("Wallet balance", usd(balance.usd), "Prepaid USD credit", true),
    kpi("Requests · 24 hours", integer(today.requests), "Wallet debit " + usd(today.spend_usd)),
    kpi("Requests · 30 days", integer(month.requests), integer(month.measured_requests) + " with measured tokens"),
    kpi("Usage · 30 days", usd(month.spend_usd), "Input " + integer(month.input_tokens) + " · Output " + integer(month.output_tokens)),
    kpi("Tokens · 30 days", integer(tokens), "Cached input " + integer(month.cached_tokens)),
    kpi("API keys", integer(state.keys.length), integer(activeKeys) + " active"),
  );
}

function renderOrders(status) {
  table(get("orders"), ["Order", "Method", "Amount", "Wallet credit", "Status", "Receipt", "Created"],
    (status.orders || []).map((order) => {
      const stateInfo = ORDER_STATES[order.state] || [order.state, ""];
      return [
        order.order_id,
        methodLabel(order.method),
        orderAmount(order),
        usd(order.wallet_units, 2),
        badge(stateInfo[0], stateInfo[1]),
        order.receipt || "—",
        when(order.created_at),
      ];
    }), "No payment orders yet.");
}

function accountBalanceUsd() {
  const value = state.overview?.balance?.usd;
  if (value !== undefined && value !== null) return Math.max(0, Number(value) || 0);
  return Math.max(0, Number(state.status?.quota || 0) / QUOTA_PER_USD);
}

function effectiveKeyRemaining(key) {
  const account = accountBalanceUsd();
  if (key.unlimited_quota) {
    return { effective: account, cap: null, capped: false, unlimited: true, account };
  }
  const cap = Math.max(0, Number(key.remain_quota || 0) / QUOTA_PER_USD);
  const capped = cap > account + 1e-9;
  return { effective: Math.min(cap, account), cap, capped, unlimited: false, account };
}

function remainingCell(key) {
  const info = effectiveKeyRemaining(key);
  const wrap = document.createElement("div");
  wrap.className = "key-remaining";
  const strong = document.createElement("strong");
  strong.textContent = usd(info.effective);
  strong.title = "Remaining spendable credit cannot exceed your current account balance.";
  const note = document.createElement("small");
  if (info.unlimited) note.textContent = "Account balance (no key cap)";
  else if (info.capped) note.textContent = "Capped by account balance · key limit " + usd(info.cap);
  else note.textContent = "Key limit " + usd(info.cap);
  wrap.append(strong, note);
  return wrap;
}

function modelCategoryForId(id) {
  const catalog = state.overview?.catalog || [];
  const match = catalog.find((item) => item.model === id);
  if (match) return modelCategory(match);
  if (/uncensored/i.test(id)) return "uncensored";
  if (/fixture|simulated/i.test(id)) return "simulated";
  return "standard";
}

function modelsCell(modelLimitsEnabled, modelIds) {
  const wrap = document.createElement("div");
  wrap.className = "key-models-cell";
  const ids = (modelIds || []).map((item) => String(item || "").trim()).filter(Boolean);
  if (!modelLimitsEnabled || !ids.length) {
    const catalog = state.overview?.catalog || [];
    const categories = [];
    for (const item of catalog) {
      const category = modelCategory(item);
      if (!categories.includes(category)) categories.push(category);
    }
    if (!categories.length) { categories.push("standard"); }
    const label = document.createElement("span");
    label.textContent = modelLimitsEnabled ? "None selected" : "All published models";
    wrap.append(label);
    if (!modelLimitsEnabled) {
      for (const category of categories) {
        wrap.append(document.createTextNode(" "));
        wrap.append(badge(CATEGORY_LABELS[category] || category, category === "uncensored" ? "ok" : category === "simulated" ? "warn" : ""));
      }
    }
    return wrap;
  }
  ids.forEach((id, index) => {
    if (index > 0) wrap.append(document.createTextNode(" · "));
    const item = document.createElement("span");
    item.className = "key-model-line";
    item.textContent = id + " ";
    const category = modelCategoryForId(id);
    item.append(badge(CATEGORY_LABELS[category] || category, category === "uncensored" ? "ok" : category === "simulated" ? "warn" : ""));
    wrap.append(item);
  });
  return wrap;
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
      const modelIds = key.model_limits_enabled ? String(key.model_limits || "").split(",").map((item) => item.trim()).filter(Boolean) : [];
      return [
        key.name || "Unnamed key",
        badge(stateInfo[0], stateInfo[1]),
        remainingCell(key),
        usd(key.used_quota / QUOTA_PER_USD),
        keyExpiry(key),
        modelsCell(key.model_limits_enabled, modelIds),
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

function renderChatOptions() {
  const catalog = state.overview?.catalog || [];
  const modelSelect = get("chat-model");
  if (modelSelect) {
    const current = modelSelect.value;
    const groups = new Map(CATEGORY_ORDER.map((category) => [category, []]));
    for (const model of catalog) groups.get(modelCategory(model)).push(model);
    const options = [];
    for (const category of CATEGORY_ORDER) {
      const models = groups.get(category);
      if (!models.length) continue;
      const group = document.createElement("optgroup");
      group.label = CATEGORY_LABELS[category] + " models";
      for (const model of models) {
        const option = document.createElement("option");
        option.value = model.model;
        option.textContent = model.model + " — " + model.display_name;
        group.append(option);
      }
      options.push(group);
    }
    modelSelect.replaceChildren(...options);
    if (catalog.some((model) => model.model === current)) modelSelect.value = current;
  }
  const keySelect = get("chat-key");
  if (keySelect) {
    const current = keySelect.value;
    const active = state.keys.filter((key) => key.status === 1);
    if (!active.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No active API key — create one first";
      keySelect.replaceChildren(option);
      keySelect.disabled = true;
    } else {
      keySelect.disabled = false;
      keySelect.replaceChildren(...active.map((key) => {
        const option = document.createElement("option");
        option.value = String(key.id);
        const info = effectiveKeyRemaining(key);
        option.textContent = (key.name || "API key #" + key.id) + " · "
          + usd(info.effective) + (info.unlimited ? " available" : info.capped ? " available (capped)" : " remaining");
        return option;
      }));
      if (active.some((key) => String(key.id) === current)) keySelect.value = current;
    }
  }
}

function renderChat() {
  const target = get("chat-messages");
  if (!target) return;
  if (!state.chat.length) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Start a conversation with any published model. Your selected API key authorizes and bills the request.";
    target.replaceChildren(hint);
  } else {
    target.replaceChildren(...state.chat.map((message) => {
      const bubble = document.createElement("div");
      bubble.className = "chat-bubble " + message.role;
      const role = document.createElement("span");
      role.className = "chat-role";
      role.textContent = message.role === "assistant" ? "Assistant" : "You";
      bubble.append(role);
      const text = document.createElement("div");
      text.textContent = message.content || (message.role === "assistant" ? "(No text returned)" : "");
      bubble.append(text);
      if (message.reasoning) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Reasoning";
        const reasoning = document.createElement("div");
        reasoning.textContent = message.reasoning;
        details.append(summary, reasoning);
        bubble.append(details);
      }
      return bubble;
    }));
    target.scrollTop = target.scrollHeight;
  }
  get("chat-usage").textContent = state.chatUsage || "";
}

function renderLimits() {
  const limits = state.limits;
  if (!limits) return;
  get("limits-summary").replaceChildren(
    kpi("Max key limit", "$" + Number(limits.max_key_limit_usd).toLocaleString(), "Per API key spending limit", true),
    kpi("Max expiry", integer(limits.max_expiry_days) + " days", "Optional key expiry window"),
    kpi("Published models", integer(limits.models.length), "Available to your keys"),
    kpi("Output limit", integer(limits.max_output_tokens) + " tokens", "Per request"),
    kpi("Prompt limit", integer(Math.round(limits.max_prompt_bytes / 1024)) + " KB", integer(limits.max_messages) + " messages max"),
    kpi("Credit packages", limits.packages.map((value) => "$" + value).join(" · "), "Credit top-up options"),
  );
  table(get("limits-keys"), ["Key", "Status", "Remaining", "Used", "Expires", "Allowed models"],
    limits.keys.map((row) => {
      const key = state.keys.find((item) => item.id === row.id);
      const status = key ? keyState(key) : [row.status === 1 ? "Active" : "Status " + row.status, row.status === 1 ? "ok" : ""];
      const remainingKey = {
        unlimited_quota: row.unlimited_quota,
        remain_quota: row.unlimited_quota ? 0 : Number(row.remaining_usd || 0) * QUOTA_PER_USD,
      };
      return [
        row.name || "Key #" + row.id,
        badge(status[0], status[1]),
        remainingCell(remainingKey),
        usd(row.used_usd),
        keyExpiry({ expired_time: row.expired_time }),
        modelsCell(row.models.length > 0, row.models),
      ];
    }), "No API keys yet. Create one in API Keys.");
}

function renderReferrals() {
  const data = state.referrals;
  if (!data) return;
  get("referral-code").value = data.code;
  get("referral-link").value = data.link;
  get("referral-note").textContent = data.referred_count
    ? integer(data.referred_count) + " referred customer(s) recorded."
    : "No referred customers yet. Share your link with new users.";
  get("referral-own").textContent = data.referred_by
    ? "Referral code " + data.referred_by.code + " applied from " + data.referred_by.referrer
      + " · status: " + data.referred_by.status + "."
    : "No referral code has been applied to this account.";
  table(get("referral-list"), ["Customer", "Status", "Joined"], data.referred.map((row) => [
    row.username, badge(row.status, row.status === "rewarded" ? "ok" : ""), when(row.created_at),
  ]), "No referrals yet.");
}

function renderGrants() {
  table(get("grant-list"), ["Platform", "Audience", "Link", "Status", "Submitted"],
    (state.grants || []).map((row) => [
      row.platform, row.audience, row.link,
      badge(row.status, row.status === "approved" ? "ok" : row.status === "declined" ? "bad" : "warn"),
      when(row.created_at),
    ]), "No creator grant applications yet.");
}

function renderGpu() {
  table(get("gpu-list"), ["Use case", "Model", "Monthly budget", "Status", "Submitted"],
    (state.gpu || []).map((row) => [
      row.use_case, row.model || "—",
      row.monthly_budget_usd === null ? "—" : usd(row.monthly_budget_usd, 2),
      badge(row.status, row.status === "provisioned" ? "ok" : row.status === "declined" ? "bad" : "warn"),
      when(row.created_at),
    ]), "No dedicated GPU requests yet.");
}

function renderProfile() {
  const profile = state.profile;
  if (!profile) return;
  get("profile-account").textContent = "Username " + profile.username
    + (profile.email ? " · " + profile.email : "") + " · User ID " + profile.user_id;
  const form = get("profile-form");
  form.elements.display_name.value = profile.display_name || "";
  form.elements.company.value = profile.company || "";
  form.elements.country.value = profile.country || "";
  form.elements.billing_email.value = profile.billing_email || "";
  get("profile-state").textContent = profile.updated_at
    ? "Last updated " + when(profile.updated_at) + "." : "Complete your profile details.";
}

function renderBillingSettings() {
  const profile = state.profile || {};
  const stripe = state.status?.stripe || {};
  get("billing-stripe-state").textContent = stripe.enabled
    ? "Card payments are enabled through Stripe Checkout in USD."
    : "Card payments are not configured yet.";
  const form = get("billing-form");
  form.elements.billing_email.value = profile.billing_email || "";
  form.elements.company.value = profile.company || "";
  form.elements.country.value = profile.country || "";
  get("billing-state").textContent = profile.company || profile.billing_email
    ? "Billing details saved." : "Add company and billing email for receipts.";
  table(get("billing-list"), ["Order", "Method", "Amount", "Wallet credit", "Status", "Created"],
    (state.status.orders || []).map((order) => {
      const stateInfo = ORDER_STATES[order.state] || [order.state, ""];
      return [
        order.order_id, methodLabel(order.method), orderAmount(order),
        usd(order.wallet_units, 2), badge(stateInfo[0], stateInfo[1]), when(order.created_at),
      ];
    }), "No payment receipts yet.");
}

function renderSecurity() {
  const data = state.security;
  if (!data) return;
  const active = data.keys.filter((key) => key.status === 1).length;
  get("security-state").textContent = "Active API keys: " + active + " of " + data.keys.length
    + " · recent account events: " + data.events.length + ".";
  table(get("security-keys"), ["Key", "Status", "Allowed models"], data.keys.map((row) => [
    row.name || "Key #" + row.id,
    badge(row.status === 1 ? "Active" : "Status " + row.status, row.status === 1 ? "ok" : "warn"),
    modelsCell(row.models.length > 0, row.models),
  ]), "No API keys yet.");
  table(get("security-audit"), ["Time", "Event", "Subject", "Reference"], data.events.map((row) => [
    when(row.occurred_at), row.event, row.subject, row.reference || "—",
  ]), "No account activity yet.");
}

function schedulePoll() {
  clearPoll();
  if (!session) return;
  const waiting = (state.status.orders || []).some((order) => order.state === "pending"
    || order.state === "initiating" || order.state === "review");
  if (!waiting) return;
  const waitingMomo = (state.status.orders || []).some((order) => order.method === "momo"
    && ["pending", "initiating", "review"].includes(order.state));
  pollTimer = setTimeout(async () => {
    try { await refreshAll(); } catch (_error) { /* keep the current view */ }
  }, waitingMomo ? 5000 : 15000);
}

async function refreshAll() {
  const status = await json("/flashapi/api/status");
  if (status.admin) {
    location.replace("/flashapi/admin");
    return;
  }
  const [overview, keyData, profile, referrals, limits, grants, gpu, security] = await Promise.all([
    json("/flashapi/api/portal"),
    json("/flashapi/api/keys"),
    json("/flashapi/api/profile"),
    json("/flashapi/api/referrals"),
    json("/flashapi/api/limits"),
    json("/flashapi/api/grants"),
    json("/flashapi/api/gpu"),
    json("/flashapi/api/security"),
  ]);
  const previousStates = new Map((state.status?.orders || []).map((order) => [order.order_id, order.state]));
  state.status = status;
  state.overview = overview;
  state.keys = keyData.items || [];
  state.profile = profile;
  state.referrals = referrals;
  state.limits = limits;
  state.grants = grants.items || [];
  state.gpu = gpu.items || [];
  state.security = security;
  renderAccount(status, overview);
  renderPackages();
  renderOrders(status);
  renderCatalog(overview);
  renderKeys();
  renderUsage(overview);
  renderChatOptions();
  renderChat();
  renderLimits();
  renderReferrals();
  renderGrants();
  renderGpu();
  renderProfile();
  renderBillingSettings();
  renderSecurity();
  if ((status.orders || []).some((order) => order.method === "momo" && order.state === "credited"
    && previousStates.has(order.order_id) && previousStates.get(order.order_id) !== "credited")) {
    notice("MTM MoMo payment credited to your wallet.");
  }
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

get("choose-stripe")?.addEventListener("click", () => {
  selectedMethod = "stripe";
  renderPackages();
});

get("choose-momo")?.addEventListener("click", () => {
  selectedMethod = "momo";
  renderPackages();
});

get("pay-card").addEventListener("click", () => run(get("pay-card"), async () => {
  const order = await json("/flashapi/api/orders", { units: selectedPackage, method: "stripe" });
  const checkout = await json("/flashapi/api/orders/" + order.order_id + "/checkout", {});
  notice("Redirecting to secure Stripe card checkout…");
  location.href = checkout.url;
}));

if (get("momo-form")) {
  const momoForm = get("momo-form");
  momoForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const phone = momoForm.elements.phone.value.trim();
    if (!phone) return;
    return run(event.submitter, async () => {
      const order = await json("/flashapi/api/orders", { units: selectedPackage, method: "momo" });
      const started = await json("/flashapi/api/orders/" + order.order_id + "/momo", { phone });
      get("order-help").textContent = orderHelp("momo");
      momoForm.elements.phone.value = "";
      await refreshAll();
      notice("MTM MoMo prompt sent to " + phone + ". Approve the PIN prompt on your phone.");
      return started;
    });
  });
}

if (get("purchase")) {
  onForm("purchase", async (values) => {
    values.units = Number(values.units);
    const order = await json("/flashapi/api/orders", values);
    get("purchase-help").textContent = orderHelp(values.method);
    get("order-help").textContent = orderHelp(values.method);
    await refreshAll();
    notice("Order created for " + orderAmount(order) + ".");
  });
}

if (get("chat-form")) {
  const chatForm = get("chat-form");
  chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const prompt = chatForm.elements.prompt.value.trim();
    if (!prompt) return;
    const config = get("chat-config");
    const model = get("chat-model").value;
    const keyValue = get("chat-key").value;
    const maxTokens = Number(config.elements.max_tokens.value || 512);
    const messages = state.chat.map((item) => ({ role: item.role, content: item.content }))
      .concat([{ role: "user", content: prompt }]);
    state.chat.push({ role: "user", content: prompt });
    renderChat();
    return run(event.submitter, async () => {
      try {
        const payload = { model, messages, max_tokens: maxTokens };
        if (keyValue) payload.key_id = Number(keyValue);
        const result = await json("/flashapi/api/chat", payload);
        state.chat.push({ role: "assistant", content: result.reply || "", reasoning: result.reasoning || "" });
        const usage = result.usage || {};
        state.chatUsage = Object.keys(usage).length
          ? "Usage · " + integer(usage.prompt_tokens || 0) + " input · "
            + integer(usage.completion_tokens || 0) + " output · "
            + integer(usage.total_tokens || 0) + " total tokens"
          : "";
        chatForm.elements.prompt.value = "";
        renderChat();
        await refreshAll();
      } catch (error) {
        state.chat.pop();
        renderChat();
        throw error;
      }
    });
  });
  get("chat-clear").addEventListener("click", () => {
    state.chat = [];
    state.chatUsage = "";
    renderChat();
    notice("Chat cleared.");
  });
}

get("referral-copy")?.addEventListener("click", async () => {
  const link = get("referral-link").value;
  if (!link) return;
  await writeClipboard(link);
  notice("Referral link copied.");
});

onForm("referral-apply", async (values) => {
  await json("/flashapi/api/referrals/apply", { code: values.code });
  await refreshAll();
  notice("Referral code applied.");
});

onForm("grant-form", async (values, form) => {
  const result = await json("/flashapi/api/grants", values);
  form.reset();
  await refreshAll();
  notice("Creator grant application #" + result.created_id + " submitted.");
});

onForm("gpu-form", async (values, form) => {
  await json("/flashapi/api/gpu", {
    use_case: values.use_case,
    model: values.model,
    monthly_budget_usd: values.monthly_budget_usd,
    notes: values.notes,
  });
  form.reset();
  await refreshAll();
  notice("Dedicated GPU request submitted.");
});

onForm("profile-form", async (values) => {
  await json("/flashapi/api/profile", values);
  await refreshAll();
  notice("Profile saved.");
});

onForm("billing-form", async (values) => {
  await json("/flashapi/api/profile", {
    billing_email: values.billing_email,
    company: values.company,
    country: values.country,
  });
  await refreshAll();
  notice("Billing details saved.");
});

function checkoutMessage() {
  const params = new URLSearchParams(location.search);
  const result = params.get("stripe");
  if (!result) return;
  if (result === "success") notice("Card payment completed. Your credit is added as soon as Stripe confirms the payment.");
  else if (result === "cancel") notice("Card checkout was cancelled. No charge was made.");
  const clean = new URL(location.href);
  clean.search = "";
  clean.hash = "#billing";
  try { history.replaceState(null, "", clean.pathname + clean.hash); } catch (_error) { /* history unavailable */ }
  showView("billing");
}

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
  checkoutMessage();
  try {
    await refreshAll();
  } catch (error) {
    notice(error.message);
  }
}

start();
