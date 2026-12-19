"use strict";

const STORAGE = "flashapi.session";
const get = (id) => document.getElementById(id);
const notice = (text, error = false) => {
  const target = get("notice");
  target.textContent = text;
  target.classList.toggle("error", Boolean(error));
};

async function json(path, body, identity) {
  const headers = { Accept: "application/json" };
  if (identity && identity.token) {
    headers.Authorization = "Bearer " + identity.token;
    headers["New-Api-User"] = String(identity.user);
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const options = { headers, method: body === undefined ? "GET" : "POST" };
  if (body !== undefined) options.body = JSON.stringify(body);
  const response = await fetch(path, options);
  let data;
  try { data = await response.json(); } catch (_error) { data = {}; }
  if (!response.ok || data.success === false) {
    throw new Error(data.error?.message || data.message || "The request failed.");
  }
  return data;
}

function saved() {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE) || "null");
    return value && typeof value.token === "string" && Number.isInteger(value.user) ? value : null;
  } catch (_error) {
    return null;
  }
}

function store(identity) {
  try { sessionStorage.setItem(STORAGE, JSON.stringify(identity)); } catch (_error) { /* storage unavailable */ }
}

function run(trigger, action) {
  notice("");
  if (trigger) trigger.disabled = true;
  return action().catch((error) => notice(error.message, true)).finally(() => { if (trigger) trigger.disabled = false; });
}

let session;
let emailVerification = true;

async function loadPublicStatus() {
  try {
    const response = await fetch("/api/status", { headers: { Accept: "application/json" } });
    const payload = await response.json();
    emailVerification = Boolean(payload?.data?.email_verification);
  } catch (_error) {
    emailVerification = true;
  }
  const hint = get("sign-up")?.querySelector(".hint");
  if (hint && !emailVerification) {
    hint.textContent = "Registration creates a customer account with an empty prepaid wallet; add credit in the console before sending requests.";
  }
}

function sendCode() {
  const form = get("sign-up");
  const email = String(form.elements.email.value || "").trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    notice("Enter a valid email address first.", true);
    return;
  }
  const trigger = get("send-code");
  run(trigger, async () => {
    const response = await fetch("/api/verification?email=" + encodeURIComponent(email), { headers: { Accept: "application/json" } });
    const payload = await response.json();
    if (!response.ok || payload.success === false) {
      throw new Error(payload.message || "The verification email could not be sent.");
    }
    notice("Verification code sent. Check your inbox, then enter the code.");
  });
}

async function enter(identity) {
  session = identity;
  store(identity);
  const status = await json("/flashapi/api/status", undefined, identity);
  const destination = status.admin ? "/flashapi/admin" : "/flashapi/wallet";
  if (status.admin) {
    const probe = await fetch(destination, { method: "HEAD" });
    if (!probe.ok) {
      throw new Error("Signed in as administrator. The operations console is available on the private port; reopen it through the SSH tunnel.");
    }
  }
  location.replace(destination);
}

function showTab(which) {
  const signin = which === "signin";
  get("sign-in").hidden = !signin;
  get("sign-up").hidden = signin;
  get("tab-signin").classList.toggle("active", signin);
  get("tab-signup").classList.toggle("active", !signin);
  get("tab-signin").setAttribute("aria-selected", String(signin));
  get("tab-signup").setAttribute("aria-selected", String(!signin));
  notice("");
}

get("tab-signin").addEventListener("click", () => showTab("signin"));
get("tab-signup").addEventListener("click", () => showTab("signup"));
get("send-code").addEventListener("click", sendCode);

get("sign-in").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  return run(event.submitter, async () => {
    const username = String(data.get("username") || "").trim();
    const password = String(data.get("password") || "");
    form.elements.password.value = "";
    const response = await json("/api/user/login", { username, password });
    const auth = response.data;
    if (!auth?.access_token || !auth?.user?.id) {
      throw new Error("Complete additional verification in the gateway dashboard, then use a console access token here.");
    }
    await enter({ token: auth.access_token, user: auth.user.id });
  });
});

get("use-token").addEventListener("click", () => run(get("use-token"), async () => {
  const form = get("sign-in");
  const token = form.elements.access_token.value.trim();
  const user = Number(form.elements.user_id.value);
  if (!token || !Number.isInteger(user) || user < 1) throw new Error("Enter the account ID and console access token.");
  form.elements.access_token.value = "";
  await enter({ token, user });
}));

get("sign-up").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  return run(event.submitter, async () => {
    const username = String(data.get("username") || "").trim();
    const email = String(data.get("email") || "").trim();
    const code = String(data.get("code") || "").trim();
    const password = String(data.get("password") || "");
    if (password !== String(data.get("confirm") || "")) throw new Error("The passwords do not match.");
    if (password.length < 8) throw new Error("Use at least 8 characters for the password.");
    const body = { username, password, email };
    if (emailVerification) {
      if (!code) throw new Error("Enter the verification code sent to your email.");
      body.verification_code = code;
    }
    await json("/api/user/register", body);
    form.elements.password.value = "";
    form.elements.confirm.value = "";
    form.elements.code.value = "";
    const response = await json("/api/user/login", { username, password });
    const auth = response.data;
    if (auth?.access_token && auth?.user?.id) {
      await enter({ token: auth.access_token, user: auth.user.id });
      return;
    }
    showTab("signin");
    get("sign-in").elements.username.value = username;
    notice("Account created. Sign in to continue.");
  });
});

loadPublicStatus();
if (location.pathname.replace(/\/+$/, "") === "/register") showTab("signup");
const params = new URLSearchParams(location.search);
if (params.get("mode") === "signup") showTab("signup");
if (params.get("signedout") === "1") notice("You have been signed out.");

const existing = saved();
if (existing) {
  enter(existing).catch(() => {
    try { sessionStorage.removeItem(STORAGE); } catch (_error) { /* storage unavailable */ }
  });
}
