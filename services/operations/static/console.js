"use strict";

const STORAGE = "flashapi.session";
const get = (id) => document.getElementById(id);
let noticeTimer;
const notice = (text) => {
  const target = get("notice");
  if (target) target.textContent = text;
  let toast = get("console-toast");
  if (!text) {
    if (toast) toast.remove();
    if (noticeTimer) clearTimeout(noticeTimer);
    return;
  }
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "console-toast";
    toast.className = "console-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    toast.addEventListener("click", () => notice(""));
    document.body.append(toast);
  }
  toast.textContent = text;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice(""), 7000);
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
const orderAmount = (order) => {
  const value = Number(order.amount_minor ?? 0) / 100;
  return "$" + (order.currency === "USD" ? value : value / Number(order.legacy_rate || 1)).toFixed(2);
};
const methodLabel = (method) => ({ stripe: "Card (Stripe)", simulated: "Simulated (testing)", manual: "Legacy order" }[method] || "Legacy order");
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
    if (field.name === "api_key") field.value = provider.api_key || "";
    else if (field.name && provider[field.name] !== undefined) field.value = provider[field.name] ?? "";
  }
  resetSecretInputs(form);
  form.elements.slug.focus();
  showView("providers");
  notice("Editing " + provider.slug + ". Saved key loaded; save to update the provider.");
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
    methodLabel(order.method),
    orderAmount(order),
    orderStatus(order.state),
    order.receipt || "—",
  ]);
  table(get("overview-orders"), ["Order", "Method", "Amount", "Status", "Receipt"], recent, "No payment orders yet.");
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
      const balance = provider.upstream_balance === null || provider.upstream_balance === undefined
        ? "Balance not checked"
        : "Balance " + (provider.upstream_currency || "") + " " + Number(provider.upstream_balance).toFixed(4)
          + (provider.upstream_check_result === "ok" ? "" : " (unavailable)");
      const upstream = [provider.last_result, provider.has_key ? "Key stored" : "No external key",
        balance, String(provider.requests_remaining) + " approved requests left"].join(" · ");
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
  table(get("orders"), ["Customer", "Order", "Method", "Amount", "Credit USD", "Status", "Receipt"],
    orders.map((order) => [
      "User " + order.user_id,
      order.order_id,
      methodLabel(order.method),
      orderAmount(order),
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

function renderDeepSeekBalance(balance) {
  const valueEl = get("deepseek-balance");
  const metaEl = get("deepseek-balance-meta");
  if (!valueEl) return;
  valueEl.classList.remove("bad");
  if (!balance) {
    valueEl.textContent = "Not checked";
    if (metaEl) metaEl.textContent = "";
    return;
  }
  if (!balance.ok) {
    valueEl.textContent = "Unavailable";
    valueEl.classList.add("bad");
    if (metaEl) metaEl.textContent = balance.error || "Could not fetch the DeepSeek balance.";
    return;
  }
  const infos = Array.isArray(balance.balances) ? balance.balances : [];
  const primary = infos.find((item) => String(item.currency).toUpperCase() === "USD") || infos[0];
  if (!primary) {
    valueEl.textContent = "No balance returned";
    if (metaEl) metaEl.textContent = "";
    return;
  }
  const total = Number(primary.total_balance);
  const amount = Number.isFinite(total)
    ? (String(primary.currency).toUpperCase() === "USD" ? "$" + total.toFixed(2) : primary.currency + " " + total.toFixed(2))
    : primary.currency + " " + primary.total_balance;
  valueEl.textContent = amount + (balance.is_available === false ? " (unavailable)" : " available");
  if (balance.is_available === false) valueEl.classList.add("bad");
  if (metaEl) {
    metaEl.textContent = infos.map((item) =>
      item.currency + " total " + item.total_balance + " · granted " + item.granted_balance + " · topped up " + item.topped_up_balance
    ).join(" | ") + (balance.checked_at ? " · checked " + new Date(balance.checked_at).toLocaleString() : "");
  }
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
  if (get("bf16-account-state")) {
    try {
      const settings = await json("/flashapi/api/bf16");
      const form = get("bf16-account");
      form.elements.base_url.value = settings.base_url || "https://api.bf16.ai/v1";
      form.elements.markup_percent.value = settings.markup_percent ?? "100";
      form.elements.include_cost.checked = Boolean(settings.include_cost);
      form.elements.require_resale.checked = Boolean(settings.require_resale);
      form.elements.api_key.value = settings.api_key || "";
      resetSecretInputs(form);
      const routes = settings.routes || [];
      const stored = routes.filter((row) => row.has_key).length;
      get("bf16-account-state").textContent = (settings.has_key ? "Key stored." : "API key not set.")
        + " " + stored + " of " + routes.length + " bf16.ai routes have a stored key"
        + (settings.last_sync_at ? " · last sync " + settings.last_sync_at : "") + ".";
      const detail = [];
      const balance = settings.balance || {};
      if (balance.available_usd !== null && balance.available_usd !== undefined) {
        detail.push("Balance $" + Number(balance.available_usd).toFixed(2) + " available · $"
          + Number(balance.reserved_usd || 0).toFixed(2) + " reserved");
      }
      if (balance.tier) detail.push("Tier " + balance.tier);
      if (balance.concurrency_limit !== null && balance.concurrency_limit !== undefined) {
        detail.push("Concurrency " + Number(balance.concurrency_in_use || 0) + "/" + balance.concurrency_limit);
      }
      if (balance.result === "unavailable") detail.push("Last balance check failed.");
      if (settings.last_sync_note) detail.push(settings.last_sync_note);
      get("bf16-detail").textContent = detail.join(" · ");
    } catch (error) {
      get("bf16-account-state").textContent = error.message;
    }
  }
  const deepseekState = get("deepseek-account-state");
  if (deepseekState) {
    const routes = providers.filter((row) => row.kind === "openai" && (String(row.slug).startsWith("deepseek") || String(row.base_url || "").includes("api.deepseek.com")));
    const stored = routes.filter((row) => row.has_key).length;
    const form = get("deepseek-account");
    try {
      const account = await json("/flashapi/api/deepseek/account");
      deepseekState.textContent = account.has_key
        ? "Stored key loaded for " + account.slugs.join(", ") + ". Use the eye icon to view or edit it."
        : stored + " of " + routes.length + " DeepSeek routes have a stored key — enter the main account key.";
      if (form) {
        form.elements.base_url.value = account.base_url || "https://api.deepseek.com";
        form.elements.api_key.value = account.api_key || "";
        resetSecretInputs(form);
      }
      renderDeepSeekBalance(account.balance);
    } catch (error) {
      deepseekState.textContent = routes.length
        ? stored + " of " + routes.length + " DeepSeek routes have a stored key" + (stored ? "." : " — enter the main account key.")
        : error.message;
      renderDeepSeekBalance(null);
      if (form && routes.length) form.elements.base_url.value = routes[0].base_url || "https://api.deepseek.com";
    }
  }
  if (get("momo-settings")) {
    try {
      const momo = await json("/flashapi/api/momo");
      const form = get("momo-settings");
      form.elements.enabled.checked = Boolean(momo.enabled);
      form.elements.server_base_url.value = momo.server_base_url || "";
      form.elements.account_id.value = momo.account_id || "";
      form.elements.category.value = momo.category || "BIZAO";
      form.elements.receiver_account_no.value = momo.receiver_account_no || "";
      form.elements.rwf_per_usd.value = momo.rwf_per_usd || "1500";
      form.elements.country_code.value = momo.country_code || "rw";
      form.elements.mno.value = momo.mno || "mtn";
      form.elements.payment_title.value = momo.payment_title || "Bf16Tech prepaid credit";
      form.elements.payment_details.value = momo.payment_details || "Authorized customer wallet top up";
      form.elements.auth_key.value = momo.auth_key || "";
      form.elements.bearer_token.value = momo.bearer_token || "";
      form.elements.relay_token.value = momo.relay_token || "";
      resetSecretInputs(form);
      get("momo-state").textContent = (momo.ready ? "MTM MoMo is ready." : momo.enabled
        ? "MTM MoMo is enabled but incomplete." : "MTM MoMo is off.")
        + " · auth key " + (momo.has_auth_key ? "stored" : "not set")
        + " · bearer token " + (momo.has_bearer_token ? "stored" : "not set")
        + " · relay token " + (momo.has_relay_token ? "stored" : "not set");
      get("momo-admin-detail").textContent = "Receiver: " + (momo.receiver_account_no || "not set")
        + " · RWF per USD: " + Number(momo.rwf_per_usd || 0).toLocaleString()
        + " · Customer logo: " + momo.logo_url;
    } catch (error) {
      get("momo-state").textContent = error.message;
    }
  }
  if (get("stripe-settings")) {
    try {
      const stripe = await json("/flashapi/api/stripe");
      const form = get("stripe-settings");
      form.elements.enabled.checked = Boolean(stripe.enabled);
      form.elements.publishable_key.value = stripe.publishable_key || "";
      form.elements.secret_key.value = stripe.secret_key || "";
      form.elements.webhook_secret.value = stripe.webhook_secret || "";
      form.elements.unit_amount_minor.value = stripe.unit_amount_minor || 100;
      resetSecretInputs(form);
      get("stripe-state").textContent = (stripe.ready ? "Card payments are ready." : stripe.enabled
        ? "Card payments are enabled but incomplete." : "Card payments are off.")
        + " · secret " + (stripe.has_secret ? "stored" : "not set")
        + " · webhook " + (stripe.has_webhook ? "stored" : "not set");
      get("stripe-webhook").textContent = "Stripe webhook URL: " + stripe.webhook_url;
    } catch (error) {
      get("stripe-state").textContent = error.message;
    }
  }
  if (get("email-settings")) {
    try {
      const email = await json("/flashapi/api/email");
      const form = get("email-settings");
      form.elements.host.value = email.host || "";
      form.elements.port.value = email.port || 465;
      form.elements.username.value = email.username || "";
      form.elements.from_address.value = email.from_address || "";
      form.elements.system_name.value = email.system_name || "Bf16Tech";
      form.elements.secure.checked = Boolean(email.secure);
      form.elements.starttls.checked = Boolean(email.starttls);
      form.elements.verification.checked = Boolean(email.verification);
      form.elements.password.value = email.password || "";
      resetSecretInputs(form);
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

function enhanceSecretInputs() {
  document.querySelectorAll('input[type="password"]').forEach((input) => {
    if (input.dataset.secretEnhanced) return;
    input.dataset.secretEnhanced = "1";
    const wrap = document.createElement("span");
    wrap.className = "secret-field";
    input.parentNode.insertBefore(wrap, input);
    wrap.append(input);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "secret-toggle";
    toggle.setAttribute("aria-label", "Show key");
    toggle.setAttribute("aria-pressed", "false");
    toggle.title = "Show key";
    toggle.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">'
      + '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.8"/>'
      + '<circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.8"/>'
      + '<path class="eye-slash" d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
    toggle.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      toggle.classList.toggle("active", !showing);
      toggle.setAttribute("aria-pressed", String(!showing));
      toggle.setAttribute("aria-label", showing ? "Show key" : "Hide key");
      toggle.title = showing ? "Show key" : "Hide key";
    });
    wrap.append(toggle);
  });
}

function resetSecretInputs(form) {
  form.querySelectorAll("input[data-secret-enhanced]").forEach((input) => {
    const showing = input.type === "text";
    const toggle = input.parentElement?.querySelector(".secret-toggle");
    if (toggle) {
      toggle.classList.toggle("active", showing);
      toggle.setAttribute("aria-pressed", String(showing));
      toggle.setAttribute("aria-label", showing ? "Hide key" : "Show key");
      toggle.title = showing ? "Hide key" : "Show key";
    }
  });
}

async function refreshAfterSave(message) {
  notice(message);
  try { await refreshAll(false); }
  catch (error) { notice(message + " Refresh warning: " + error.message); }
}

async function run(trigger, action) {
  notice("");
  if (trigger) {
    trigger.disabled = true;
    trigger.classList.add("busy");
    trigger.setAttribute("aria-busy", "true");
  }
  try { await action(); } catch (error) { notice(error.message); }
  finally {
    if (trigger) {
      trigger.disabled = false;
      trigger.classList.remove("busy");
      trigger.removeAttribute("aria-busy");
    }
  }
}

function onForm(id, action) {
  const form = get(id);
  if (!form) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const submitter = event.submitter || form.querySelector('button[type="submit"]');
    return run(submitter, () => action(values, form));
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

get("bf16-sync").addEventListener("click", () => run(get("bf16-sync"), async () => {
  const result = await json("/flashapi/api/bf16/sync", {});
  await refreshAll(false);
  notice("bf16.ai catalog synced: " + result.synced + " models, " + result.created + " created, "
    + result.price_changes + " price revisions, " + result.skipped.length
    + " skipped. Apply the routes to the gateway before use.");
}));

get("bf16-balance").addEventListener("click", () => run(get("bf16-balance"), async () => {
  await json("/flashapi/api/bf16/balance", {});
  await refreshAll(false);
  notice("bf16.ai balance and concurrency checked.");
}));

const deepseekBalanceRefresh = get("deepseek-balance-refresh");
if (deepseekBalanceRefresh) deepseekBalanceRefresh.addEventListener("click", () => run(deepseekBalanceRefresh, async () => {
  const result = await json("/flashapi/api/deepseek/balance", {});
  renderDeepSeekBalance(result.balance);
  notice("DeepSeek main account credit balance refreshed.");
}));

onForm("provider", async (values, form) => {
  await json("/flashapi/api/providers", values);
  resetSecretInputs(form);
  await refreshAfterSave("Provider saved. Apply it to the gateway before use.");
});

onForm("bf16-account", async (values, form) => {
  const result = await json("/flashapi/api/bf16/account", {
    base_url: values.base_url,
    api_key: values.api_key,
    markup_percent: values.markup_percent,
    include_cost: values.include_cost === "on",
    require_resale: values.require_resale === "on",
  });
  if (typeof result.api_key === "string") form.elements.api_key.value = result.api_key;
  resetSecretInputs(form);
  const available = result.balance?.available_usd;
  const credit = result.balance?.result === "unavailable"
    ? " Balance check unavailable."
    : (available !== null && available !== undefined ? " Available credit: $" + Number(available).toFixed(2) + "." : "");
  await refreshAfterSave("bf16.ai account settings saved." + credit);
});

onForm("deepseek-account", async (values, form) => {
  const result = await json("/flashapi/api/deepseek/account", values);
  resetSecretInputs(form);
  await refreshAfterSave("DeepSeek main account key saved for " + result.slugs.join(", ") + ". Apply unpriced routes to the gateway before use.");
});

onForm("momo-settings", async (values, form) => {
  await json("/flashapi/api/momo", {
    enabled: values.enabled === "on",
    server_base_url: values.server_base_url,
    account_id: values.account_id,
    auth_key: values.auth_key,
    bearer_token: values.bearer_token,
    relay_token: values.relay_token,
    category: values.category,
    receiver_account_no: values.receiver_account_no,
    rwf_per_usd: values.rwf_per_usd,
    country_code: values.country_code,
    mno: values.mno,
    payment_title: values.payment_title,
    payment_details: values.payment_details,
  });
  resetSecretInputs(form);
  await refreshAfterSave("MTM MoMo settings saved.");
});

onForm("stripe-settings", async (values, form) => {
  const payload = {
    enabled: values.enabled === "on",
    publishable_key: values.publishable_key,
    secret_key: values.secret_key,
    webhook_secret: values.webhook_secret,
    unit_amount_minor: Number(values.unit_amount_minor),
  };
  await json("/flashapi/api/stripe", payload);
  resetSecretInputs(form);
  await refreshAfterSave("Card payment settings saved.");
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
  resetSecretInputs(form);
  await refreshAfterSave("Email settings saved.");
});

onForm("authorization", async ({ slug, ...values }) => {
  values.requests = Number(values.requests);
  values.minutes = Number(values.minutes);
  values.accept_charges = values.accept_charges === "on";
  await json("/flashapi/api/providers/" + encodeURIComponent(slug) + "/authorization", values);
  await refreshAfterSave("Provider authorization saved.");
});

onForm("commercial", async (values) => {
  values.confirm_commercial = values.confirm_commercial === "on";
  values.confirm_payments = values.confirm_payments === "on";
  await json("/flashapi/api/commercial", values);
  await refreshAfterSave("Commercial access setting saved.");
});

onForm("settlement", async ({ order_id, ...values }) => {
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/settle", values);
  await refreshAfterSave("Wallet credit verified.");
});

onForm("refund", async ({ order_id, ...values }) => {
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/refund-record", values);
  await refreshAfterSave("Reconciled refund recorded.");
});

enhanceSecretInputs();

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
