"use strict";

const get = (id) => document.getElementById(id);
let session;
let providers = [];
const notice = (text) => { get("notice").textContent = text; };

async function json(path, body, identity = session) {
  const headers = {};
  if (identity) {
    headers.Authorization = "Bearer " + identity.token;
    headers["New-Api-User"] = String(identity.user);
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const options = { headers, method: body === undefined ? "GET" : "POST" };
  if (body !== undefined) options.body = JSON.stringify(body);
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok || data.success === false) {
    throw new Error(data.error?.message || data.message || "The request failed.");
  }
  return data;
}

function table(target, headings, rows) {
  if (!target) return;
  if (!rows.length) {
    target.textContent = "No records yet.";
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
  target.replaceChildren(grid);
}

function button(text, action) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = text;
  control.addEventListener("click", () => run(action, control));
  return control;
}

function editProvider(provider) {
  const form = get("provider");
  for (const field of form.elements) {
    if (field.name === "api_key") field.value = "";
    else if (field.name && provider[field.name] !== undefined) field.value = provider[field.name] ?? "";
  }
  form.elements.slug.focus();
}

const money = (value) => Number(value).toFixed(4);
const margin = (provider, field) => {
  const retail = Number(provider["retail_" + field]);
  return retail === 0 ? "—" : ((retail - Number(provider["wholesale_" + field])) / retail * 100).toFixed(1) + "%";
};

async function refresh() {
  const state = await json("/flashapi/api/status");
  if (document.body.dataset.admin === "true" && !state.admin) {
    endSession();
    throw new Error("The operations console requires a root account.");
  }
  get("sign-in").hidden = true;
  get("workspace").hidden = false;
  get("account").textContent = state.username + " · Wallet quota " + Number(state.quota).toLocaleString();
  table(get("orders"), ["Order", "Method", "KES", "Status", "Receipt"], state.orders.map(order => [
    order.order_id, order.method, (order.kes_minor / 100).toFixed(2), order.state, order.receipt || "—",
  ]));
  if (!get("providers")) return;
  providers = state.providers;
  table(get("providers"), ["Provider and model", "Upstream", "Commercial", "Projected margin (in / cached / out)", "Controls"],
    providers.map(provider => {
      const actions = document.createElement("div");
      actions.className = "row-actions";
      actions.append(button("Edit", () => editProvider(provider)));
      if (!provider.pricing_applied) actions.append(button("Apply to gateway", async () => {
        await json("/flashapi/api/providers/" + provider.slug + "/publish", {});
        await refresh();
        notice("Provider pricing and routing applied.");
      }));
      return [
        provider.display_name + " · " + provider.model,
        [provider.last_result, provider.has_key ? "Key stored" : "No external key",
         String(provider.requests_remaining) + " approved requests left"].join(" · "),
        provider.commercial_reference ? "Permission recorded" : "Pending",
        ["input", "cached", "output"].map(field => margin(provider, field)).join(" / "),
        actions,
      ];
    }));
  get("commercial-state").textContent = state.commercial.commercial_enabled
    ? "Commercial access open."
    : "Commercial access closed.";
  table(get("analytics"), ["Provider", "Calls", "Missing token usage", "Input tokens", "Output tokens", "Est. cost USD", "List retail USD", "Billed quota"],
    state.analytics.map(row => [row.provider_slug, row.requests, row.missing_usage, row.input_tokens, row.output_tokens,
      money(row.estimated_wholesale_usd), money(row.list_retail_usd), row.billed_quota]));
}

async function run(action, trigger) {
  notice("");
  if (trigger) trigger.disabled = true;
  try { await action(); } catch (error) { notice(error.message); }
  finally { if (trigger) trigger.disabled = false; }
}

function onForm(id, action) {
  const form = get(id);
  if (!form) return;
  form.addEventListener("submit", event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    return run(() => action(values, form), event.submitter);
  });
}

function endSession() {
  session = undefined;
  get("workspace").hidden = true;
  get("sign-in").hidden = false;
}

onForm("sign-in", async ({ username, password }, form) => {
  form.elements.password.value = "";
  const { data } = await json("/api/user/login", { username, password }, null);
  if (!data?.access_token || !data?.user?.id) {
    throw new Error("Complete additional verification in the gateway dashboard, then use a console access token here.");
  }
  session = { token: data.access_token, user: data.user.id };
  await refresh();
  if (get("finance")) await refreshFinance(true);
});
get("use-token").addEventListener("click", () => run(async () => {
  const form = get("sign-in");
  session = { token: form.elements.access_token.value.trim(), user: Number(form.elements.user_id.value) };
  form.elements.access_token.value = "";
  await refresh();
  if (get("finance")) await refreshFinance(true);
}, get("use-token")));
get("refresh").addEventListener("click", () => run(refresh, get("refresh")));
get("sign-out").addEventListener("click", () => run(async () => {
  try { await json("/api/user/auth/logout", {}); }
  finally { endSession(); }
}, get("sign-out")));

onForm("provider", async (values, form) => {
  form.elements.api_key.value = "";
  await json("/flashapi/api/providers", values);
  await refresh();
  notice("Provider saved. Apply it to the gateway before use.");
});
onForm("authorization", async ({ slug, ...values }) => {
  values.requests = Number(values.requests);
  values.minutes = Number(values.minutes);
  values.accept_charges = values.accept_charges === "on";
  await json("/flashapi/api/providers/" + encodeURIComponent(slug) + "/authorization", values);
  await refresh();
  notice("Provider authorization saved.");
});
onForm("commercial", async (values) => {
  values.confirm_commercial = values.confirm_commercial === "on";
  values.confirm_payments = values.confirm_payments === "on";
  await json("/flashapi/api/commercial", values);
  await refresh();
  notice("Commercial access setting saved.");
});
onForm("settlement", async ({ order_id, ...values }) => {
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/settle", values);
  await refresh();
  notice("Wallet credit verified.");
});
onForm("refund", async ({ order_id, ...values }) => {
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/refund-record", values);
  await refresh();
  notice("Reconciled refund recorded.");
});
onForm("purchase", async (values) => {
  values.units = Number(values.units);
  const order = await json("/flashapi/api/orders", values);
  get("initiate").elements.order_id.value = order.order_id;
  await refresh();
  notice("Order created for KES " + (order.kes_minor / 100).toFixed(2) + ".");
});
onForm("initiate", async ({ order_id, ...values }, form) => {
  form.elements.mobile.value = "";
  await json("/flashapi/api/orders/" + encodeURIComponent(order_id.trim()) + "/initiate", values);
  await refresh();
  notice("Check the chosen Safaricom number for the STK prompt.");
});
