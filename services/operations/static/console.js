"use strict";

const STORAGE = "flashapi.session";
const get = (id) => document.getElementById(id);
const notice = (text) => {
  const target = get("notice");
  if (target) target.textContent = text;
};
let session;
let providers = [];
let lastState;
let adminOrder = [];

const VIEW_TITLES = {
  overview: "Overview",
  providers: "Models and providers",
  authorization: "Provider authorizations",
  payments: "Payments and reconciliation",
  email: "Email and SMTP",
  commercial: "Commercial access",
  finance: "Financial management",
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
      else cell.textContent = value ?? "";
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

const money = (value) => "USD " + (Number(value ?? 0)).toFixed(4);
const integer = (value) => Number(value ?? 0).toLocaleString();
const orderStatus = (value) => {
  const map = { credited: "ok", verified: "ok", pending: "warn", initiating: "warn", review: "warn", failed: "bad", refunded: "warn" };
  return badge(value, map[value] || "");
};

function margin(provider, field) {
  const retail = Number(provider["retail_" + field]);
  return retail === 0 ? "—" : ((retail - Number(provider["wholesale_" + field])) / retail * 100).toFixed(1) + "%";
}

function editProvider(provider) {
  const form = get("provider");
  for (const field of form.elements) {
    if (field.name === "api_key") field.value = "";
    else if (field.name && provider[field.name] !== undefined) field.value = provider[field.name] ?? "";
  }
  form.elements.slug.focus();
  showView("providers");
  notice("Editing " + provider.slug + ". Save to update the provider.");
}

function renderOverview(state) {
  const routes = state.providers || [];
  const analytics = state.analytics || [];
  const orders = state.orders || [];
  const calls = analytics.reduce((total, row) => total + Number(row.requests || 0), 0);
  const cost = analytics.reduce((total, row) => total + Number(row.estimated_wholesale_usd || 0), 0);
  const retail = analytics.reduce((total, row) => total + Number(row.list_retail_usd || 0), 0);
  const approved = routes.reduce((total, row) => total + Number(row.requests_remaining || 0), 0);
  const published = routes.filter((row) => row.pricing_applied).length;
  const pending = orders.filter((row) => ["pending", "initiating", "review", "verified"].includes(row.state)).length;
  const commercial = state.commercial?.commercial_enabled;
  get("overview-metrics").replaceChildren(
    kpi("Published models", integer(published), routes.length + " configured routes", true),
    kpi("Approved requests left", integer(approved), routes.filter((row) => row.has_key).length + " with stored key"),
    kpi("Pending orders", integer(pending), orders.length + " orders in this scope"),
    kpi("Calls · 7 days", integer(calls), "Est. cost " + money(cost)),
    kpi("List retail · 7 days", money(retail), "Based on saved rates"),
    kpi("Commercial access", commercial ? "Open" : "Closed", state.commercial?.install_mode === "commercial" ? "Commercial deployment" : "Testing deployment", commercial),
  );
  const recent = orders.slice(0, 5).map((order) => [
    order.order_id,
    order.method,
    "KES " + (Number(order.kes_minor) / 100).toFixed(2),
    orderStatus(order.state),
    order.receipt || "—",
  ]);
  table(get("overview-orders"), ["Order", "Method", "KES", "Status", "Receipt"], recent, "No payment orders yet.");
}

function renderProviders(list) {
  table(get("providers"), ["Provider and model", "Upstream", "Commercial", "Projected margin (in / cached / out)", "Controls"],
    list.map((provider) => {
      const actions = document.createElement("div");
      actions.className = "row-actions";
      actions.append(button("Edit", () => editProvider(provider)));
      if (!provider.pricing_applied) actions.append(button("Apply to gateway", async () => {
        await json("/flashapi/api/providers/" + provider.slug + "/publish", {});
        await refresh();
        notice("Provider pricing and routing applied.");
      }));
      const upstream = [provider.last_result, provider.has_key ? "Key stored" : "No external key",
        String(provider.requests_remaining) + " approved requests left"].join(" · ");
      return [
        provider.display_name + " · " + provider.model,
        upstream,
        provider.commercial_reference ? "Permission recorded" : "Pending",
        ["input", "cached", "output"].map((field) => margin(provider, field)).join(" / "),
        actions,
      ];
    }), "No providers configured yet.");
}

function renderOrders(orders) {
  table(get("orders"), ["Customer", "Order", "Method", "KES", "Credit USD", "Status", "Receipt"],
    orders.map((order) => [
      "User " + order.user_id,
      order.order_id,
      order.method,
      "KES " + (Number(order.kes_minor) / 100).toFixed(2),
      Number(order.wallet_units).toFixed(2),
      orderStatus(order.state),
      order.receipt || "—",
    ]), "No payment orders in this mode yet.");
}

function renderAnalytics(rows) {
  table(get("analytics"), ["Provider", "Calls", "Missing token usage", "Input tokens", "Output tokens", "Est. cost USD", "List retail USD", "Billed quota"],
    rows.map((row) => [row.provider_slug, row.requests, row.missing_usage, row.input_tokens, row.output_tokens,
      money(row.estimated_wholesale_usd), money(row.list_retail_usd), row.billed_quota]), "No provider activity in the last seven days.");
}

async function refresh() {
  const state = await json("/flashapi/api/status");
  if (!state.admin) {
    endSession(false);
    location.replace("/flashapi/wallet");
    return;
  }
  lastState = state;
  get("account").textContent = state.username + " · quota " + Number(state.quota).toLocaleString();
  providers = state.providers || [];
  renderOverview(state);
  renderProviders(providers);
  renderOrders(state.orders || []);
  renderAnalytics(state.analytics || []);
  const commercialState = get("commercial-state");
  if (commercialState) {
    commercialState.textContent = state.commercial?.commercial_enabled
      ? "Commercial access is open. Paid payments are " + (state.commercial.paid_payments_enabled ? "enabled." : "closed.")
      : "Commercial access is closed.";
  }
  const deepseekState = get("deepseek-account-state");
  if (deepseekState) {
    const routes = providers.filter((row) => row.kind === "openai" && (String(row.slug).startsWith("deepseek") || String(row.base_url || "").includes("api.deepseek.com")));
    const stored = routes.filter((row) => row.has_key).length;
    deepseekState.textContent = routes.length
      ? stored + " of " + routes.length + " DeepSeek routes have a stored key" + (stored ? "." : " — enter the main account key.")
      : "No DeepSeek routes are configured.";
    const form = get("deepseek-account");
    if (form && routes.length) form.elements.base_url.value = routes[0].base_url || "https://api.deepseek.com";
  }
  if (get("email-settings")) {
    try {
      const email = await json("/flashapi/api/email");
      const form = get("email-settings");
      form.elements.host.value = email.host || "";
      form.elements.port.value = email.port || 465;
      form.elements.username.value = email.username || "";
      form.elements.from_address.value = email.from_address || "";
      form.elements.system_name.value = email.system_name || "FlashAPI";
      form.elements.secure.checked = Boolean(email.secure);
      form.elements.starttls.checked = Boolean(email.starttls);
      form.elements.verification.checked = Boolean(email.verification);
      form.elements.password.value = "";
      get("email-state").textContent = (email.host ? "Configured host: " + email.host + ":" + email.port : "SMTP is not configured yet.")
        + " · password " + (email.has_password ? "stored" : "not set")
        + " · email verification " + (email.verification ? "required" : "optional") + ".";
    } catch (error) {
      get("email-state").textContent = error.message;
    }
  }
}

async function refreshAll(populateFinance = false) {
  await refresh();
  if (typeof refreshFinance === "function" && get("finance")) {
    await refreshFinance(populateFinance);
  }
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

function endSession(redirect = true) {
  session = undefined;
  try { sessionStorage.removeItem(STORAGE); } catch (_error) { /* storage unavailable */ }
  if (redirect) location.replace("/flashapi/login?signedout=1");
}

function showView(name) {
  if (!VIEW_TITLES[name]) name = "overview";
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.view === name);
  });
  document.querySelectorAll(".view").forEach((section) => {
    section.hidden = section.id !== "view-" + name;
  });
  get("page-title").textContent = VIEW_TITLES[name];
  try { history.replaceState(null, "", "#" + name); } catch (_error) { /* history unavailable */ }
}

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => showView(item.dataset.view));
});

get("refresh").addEventListener("click", () => run(get("refresh"), async () => {
  await refreshAll(false);
  notice("Operations console refreshed.");
}));

get("sign-out").addEventListener("click", () => run(get("sign-out"), async () => {
  try { await json("/api/user/auth/logout", {}); }
  finally { endSession(true); }
}));

onForm("provider", async (values, form) => {
  form.elements.api_key.value = "";
  await json("/flashapi/api/providers", values);
  await refreshAll(false);
  notice("Provider saved. Apply it to the gateway before use.");
});

onForm("deepseek-account", async (values, form) => {
  form.elements.api_key.value = "";
  const result = await json("/flashapi/api/deepseek/account", values);
  await refreshAll(false);
  notice("DeepSeek main account key saved for " + result.slugs.join(", ") + ". Apply unpriced routes to the gateway before use.");
});

onForm("email-settings", async (values, form) => {
  const payload = {
    host: values.host,
    port: Number(values.port),
    username: values.username,
    password: values.password,
    from_address: values.from_address,
    system_name: values.system_name,
    secure: values.secure === "on",
    starttls: values.starttls === "on",
    verification: values.verification === "on",
  };
  await json("/flashapi/api/email", payload);
  form.elements.password.value = "";
  await refreshAll(false);
  notice("Email settings saved.");
});

onForm("authorization", async ({ slug, ...values }) => {
  values.requests = Number(values.requests);
  values.minutes = Number(values.minutes);
  values.accept_charges = values.accept_charges === "on";
  await json("/flashapi/api/providers/" + encodeURIComponent(slug) + "/authorization", values);
  await refreshAll(false);
  notice("Provider authorization saved.");
});

onForm("commercial", async (values) => {
  values.confirm_commercial = values.confirm_commercial === "on";
  values.confirm_payments = values.confirm_payments === "on";
  await json("/flashapi/api/commercial", values);
  await refreshAll(false);
  notice("Commercial access setting saved.");
});

onForm("settlement", async ({ order_id, ...values }) => {
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/settle", values);
  await refreshAll(false);
  notice("Wallet credit verified.");
});

onForm("refund", async ({ order_id, ...values }) => {
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/refund-record", values);
  await refreshAll(false);
  notice("Reconciled refund recorded.");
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
    await refreshAll(true);
  } catch (error) {
    notice(error.message);
  }
}

start();
