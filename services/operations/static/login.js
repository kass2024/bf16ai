"use strict";

const STORAGE = "flashapi.session";
const get = (id) => document.getElementById(id);
const notice = (text, error = false) => {
  const target = get("notice");
  target.textContent = text;
  target.classList.toggle("error", Boolean(error));
};

function enhancePasswordInputs() {
  document.querySelectorAll('.auth-form input[type="password"]').forEach((input) => {
    if (input.dataset.secretEnhanced) return;
    input.dataset.secretEnhanced = "1";
    const wrap = document.createElement("span");
    wrap.className = "secret-field";
    input.parentNode.insertBefore(wrap, input);
    wrap.append(input);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "secret-toggle";
    toggle.setAttribute("aria-label", "Show password");
    toggle.setAttribute("aria-pressed", "false");
    toggle.title = "Show password";
    toggle.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">'
      + '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.8"/>'
      + '<circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.8"/>'
      + '<path class="eye-slash" d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
    toggle.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      toggle.classList.toggle("active", !showing);
      toggle.setAttribute("aria-pressed", String(!showing));
      toggle.setAttribute("aria-label", showing ? "Show password" : "Hide password");
      toggle.title = showing ? "Show password" : "Hide password";
    });
    wrap.append(toggle);
  });
}

function loginNotice(message, code) {
  if (code === "AUTH_SESSION_LIMIT" || message === "Conflict") {
    return "This account has reached its limit of active login sessions, so a new sign-in was refused. Old sessions need to be cleared before signing in again.";
  }
  if (/username or password is incorrect/i.test(message)) {
    return message + " Check for extra spaces and use the eye button to verify the password.";
  }
  return message;
}

enhancePasswordInputs();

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
    const error = new Error(data.error?.message || data.message || response.statusText || "The request failed.");
    error.code = data.code || "";
    throw error;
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
  return action().catch((error) => notice(loginNotice(error.message, error.code), true)).finally(() => { if (trigger) trigger.disabled = false; });
}

let session;
let emailVerification = false;

function applyVerificationVisibility() {
  const row = get("verification-row");
  if (row) row.hidden = !emailVerification;
  const hint = get("sign-up")?.querySelector(".hint");
  if (hint) {
    hint.textContent = emailVerification
      ? "We email a verification code to confirm your address. Registration creates a customer account with an empty prepaid wallet; add credit in the console before sending requests."
      : "Registration creates a customer account with an empty prepaid wallet; add credit in the console before sending requests.";
  }
}

async function loadPublicStatus() {
  try {
    const response = await fetch("/api/status", { headers: { Accept: "application/json" } });
    const payload = await response.json();
    emailVerification = payload?.data?.email_verification === true;
  } catch (_error) {
    emailVerification = false;
  }
  applyVerificationVisibility();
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
      location.replace("/dashboard");
      return;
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
