import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes, randomUUID, createHash, createCipheriv, createDecipheriv, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { openDb } from './db.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
if (existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
const env = process.env;
const PORT = Number(env.PORT || 3000), HOST = env.HOST || '127.0.0.1';
const PUBLIC_URL = env.PUBLIC_URL || `http://localhost:${PORT}`;
const SECURE = PUBLIC_URL.startsWith('https:');
const db = openDb(env.DB_FILE || path.join(ROOT, 'data', 'platform.db'));

// ---- Models. Prices are DeepSeek's peak prices per 1M tokens (checked 2026-12-26), so real cost is never above what is counted.
const PRICE = {
  'deepseek-flash': { hit: 0.006, miss: 0.3, out: 1.2 },
  'deepseek-v4-pro': { hit: 0.044, miss: 1.32, out: 3.96 },
  'deepseek/deepseek-v4.1-flash-uncensored': { hit: 0.045, miss: 0.24, out: 0.9 }
};
const MODES = {
  fast: { provider: 'deepseek', model: 'deepseek-flash', thinking: false, max: 8192, vision: true, web: true },
  think: { provider: 'deepseek', model: 'deepseek-flash', thinking: true, max: 24000, vision: true, web: true },
  pro: { provider: 'deepseek', model: 'deepseek-v4-pro', thinking: true, max: 24000, vision: false, web: false },
  uncensored: { provider: 'bf16', model: 'deepseek/deepseek-v4.1-flash-uncensored', thinking: false, max: 16384, vision: false, web: false }
};
const MODEL_ALIAS = {
  fast: 'fast', flash: 'fast', 'deepseek-flash': 'fast',
  think: 'think', thinking: 'think', 'deepseek-thinking': 'think',
  pro: 'pro', 'deepseek-v4-pro': 'pro', 'deepseek-pro': 'pro',
  uncensored: 'uncensored', 'uncensored-fast': 'uncensored', bf16: 'uncensored',
  'deepseek-v4.1-flash-uncensored': 'uncensored',
  'deepseek/deepseek-v4.1-flash-uncensored': 'uncensored'
};
const HISTORY_CHARS = 120_000; // older messages beyond this are not resent, which keeps costs predictable
const DAY = 86400_000, PERIOD = 30 * DAY;

// ---- Helpers
const cache = new Map();
const q = sql => { let s = cache.get(sql); if (!s) cache.set(sql, s = db.prepare(sql)); return s; };
const scrypt = promisify(scryptCb);
const sha = s => createHash('sha256').update(s).digest('hex');
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const str = (v, max, name) => { if (typeof v !== 'string' || !v.trim()) fail(400, `${name} is required.`); if (v.length > max) fail(400, `${name} is too long.`); return v.trim(); };
const setting = k => q('SELECT value FROM settings WHERE key=?').get(k)?.value ?? '';
const fill = t => t.replaceAll('{brand}', setting('brand')).replaceAll('{contact}', setting('contact') || 'not set yet').replaceAll('{date}', new Date().toISOString().slice(0, 10));
const parse = v => v ? JSON.parse(v) : null;
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

// ---- Provider accounts (same pattern as the main Bf16Tech stack: encrypted at rest, admin-visible, balance-checked)
const PROVIDER_KEY = /^[a-f0-9]{64}$/i.test(env.CONFIG_ENCRYPTION_KEY || '') ? Buffer.from(env.CONFIG_ENCRYPTION_KEY, 'hex') : null;
const setSetting = (k, v) => q('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
function encryptSecret(text) {
  if (!PROVIDER_KEY) fail(503, 'Provider key encryption is not configured. Set CONFIG_ENCRYPTION_KEY in the .env file and restart.');
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', PROVIDER_KEY, iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}
function decryptSecret(value) {
  if (!value || !PROVIDER_KEY) return '';
  try {
    const [v, iv, tag, data] = String(value).split(':');
    if (v !== 'v1' || !iv || !tag || !data) return '';
    const decipher = createDecipheriv('aes-256-gcm', PROVIDER_KEY, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch { return ''; }
}
const storedSecret = key => decryptSecret(setting(key));
function publicHttps(value, name) {
  let u;
  try { u = new URL(value); } catch { fail(400, `Enter a valid ${name}.`); }
  const loopback = !SECURE && u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !loopback) || u.username || u.password || u.search || u.hash || (!loopback && u.port && u.port !== '443') || (!loopback && (!u.hostname.includes('.') || /^\d+(\.\d+){3}$/.test(u.hostname) || u.hostname === 'localhost'))) fail(400, `Use a public HTTPS ${name}.`);
  return u;
}
function deepseekBase(value) {
  if (!value) return (setting('provider_deepseek_base') || env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
  return publicHttps(value, 'DeepSeek base URL').toString().replace(/\/$/, '');
}
function bf16Base(value) {
  if (!value) return (setting('provider_bf16_base') || env.BF16_BASE_URL || 'https://api.bf16.ai/v1').replace(/\/$/, '');
  const u = publicHttps(value, 'bf16.ai base URL');
  if (u.hostname !== 'api.bf16.ai' || u.pathname.replace(/\/$/, '') !== '/v1') fail(400, 'Use https://api.bf16.ai/v1 as the bf16.ai base URL.');
  return 'https://api.bf16.ai/v1';
}
function providerSettings(name) {
  if (name === 'deepseek') {
    const api = (setting('provider_deepseek_base') || env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
    return { name: 'DeepSeek', api, key: storedSecret('provider_deepseek_key') || env.DEEPSEEK_API_KEY || '', headers: {} };
  }
  if (name === 'bf16') {
    const api = (setting('provider_bf16_base') || env.BF16_BASE_URL || 'https://api.bf16.ai/v1').replace(/\/$/, '');
    const includeCost = setting('provider_bf16_include_cost') !== '0';
    return { name: 'bf16.ai', api, key: storedSecret('provider_bf16_key') || env.BF16_API_KEY || '', headers: includeCost ? { 'X-BF16-Include-Cost': 'true' } : {} };
  }
  return null;
}
function providerRoutes(name) {
  return Object.entries(MODES).filter(([, m]) => m.provider === name).map(([mode, m]) => ({
    mode, provider: m.provider, model: m.model, cost: PRICE[m.model], thinking: !!m.thinking, vision: !!m.vision, web: !!m.web
  }));
}
function providerAccountView(name) {
  const p = providerSettings(name), stored = name === 'deepseek' ? storedSecret('provider_deepseek_key') : storedSecret('provider_bf16_key');
  return {
    base_url: p.api, api_key: p.key, has_key: !!p.key, source: stored ? 'database' : (p.key ? 'env' : 'none'),
    include_cost: name === 'bf16' ? setting('provider_bf16_include_cost') !== '0' : undefined,
    routes: providerRoutes(name)
  };
}
function seedProviderSettings() {
  if (!PROVIDER_KEY) return;
  if (env.DEEPSEEK_API_KEY) {
    if (!setting('provider_deepseek_base')) setSetting('provider_deepseek_base', (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, ''));
    if (!setting('provider_deepseek_key')) setSetting('provider_deepseek_key', encryptSecret(env.DEEPSEEK_API_KEY));
  }
  if (env.BF16_API_KEY) {
    if (!setting('provider_bf16_base')) setSetting('provider_bf16_base', (env.BF16_BASE_URL || 'https://api.bf16.ai/v1').replace(/\/$/, ''));
    if (!setting('provider_bf16_key')) setSetting('provider_bf16_key', encryptSecret(env.BF16_API_KEY));
  }
  if (!setting('provider_bf16_include_cost')) setSetting('provider_bf16_include_cost', '1');
}
const balanceTime = () => new Date().toISOString();
async function deepseekBalance(base, key) {
  if (!key) return { ok: false, error: 'Save the DeepSeek API key before checking the balance.', checked_at: balanceTime() };
  let target;
  try { target = publicHttps(base || 'https://api.deepseek.com', 'DeepSeek base URL'); }
  catch { return { ok: false, error: 'The DeepSeek base URL is not configured correctly.', checked_at: balanceTime() }; }
  let root = target.pathname.replace(/\/$/, '');
  if (root.endsWith('/v1')) root = root.slice(0, -3);
  const url = target.origin + root + '/user/balance';
  try {
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'User-Agent': 'Bf16Tech-Chat' }, signal: AbortSignal.timeout(8000) });
    const text = await r.text(); let body;
    try { body = JSON.parse(text); } catch { return { ok: false, error: 'DeepSeek returned an invalid balance response.', checked_at: balanceTime() }; }
    if (!r.ok || !body || typeof body !== 'object') {
      let message = body?.error?.message || body?.error;
      if (typeof message !== 'string') message = `DeepSeek rejected the balance request (HTTP ${r.status}).`;
      return { ok: false, error: message.slice(0, 200), checked_at: balanceTime() };
    }
    const balances = [];
    for (const item of body.balance_infos || []) {
      if (!item || typeof item !== 'object' || typeof item.currency !== 'string' || item.total_balance == null) continue;
      balances.push({ currency: item.currency.slice(0, 8), total_balance: String(item.total_balance).slice(0, 32), granted_balance: String(item.granted_balance ?? '0').slice(0, 32), topped_up_balance: String(item.topped_up_balance ?? '0').slice(0, 32) });
    }
    return { ok: true, is_available: body.is_available !== false, balances, checked_at: balanceTime() };
  } catch { return { ok: false, error: 'DeepSeek could not be reached.', checked_at: balanceTime() }; }
}
async function bf16Balance(base, key) {
  if (!key) return { ok: false, error: 'Save the bf16.ai API key before checking the balance.', checked_at: balanceTime() };
  let target;
  try { target = publicHttps(base || 'https://api.bf16.ai/v1', 'bf16.ai base URL'); }
  catch { return { ok: false, error: 'The bf16.ai base URL is not configured correctly.', checked_at: balanceTime() }; }
  try {
    const r = await fetch(target.toString().replace(/\/$/, '') + '/me', { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'User-Agent': 'Bf16Tech-Chat' }, signal: AbortSignal.timeout(8000) });
    const text = await r.text(); let body;
    try { body = JSON.parse(text); } catch { return { ok: false, error: 'bf16.ai returned an invalid balance response.', checked_at: balanceTime() }; }
    if (!r.ok || !body || typeof body !== 'object') {
      let message = body?.error?.message || body?.error;
      if (typeof message !== 'string') message = `bf16.ai rejected the balance request (HTTP ${r.status}).`;
      return { ok: false, error: message.slice(0, 200), checked_at: balanceTime() };
    }
    const bal = body.balance && typeof body.balance === 'object' ? body.balance : {};
    const tier = body.tier && typeof body.tier === 'object' ? body.tier : {};
    const con = body.concurrency && typeof body.concurrency === 'object' ? body.concurrency : {};
    return { ok: true, available_usd: bal.available_usd ?? null, reserved_usd: bal.reserved_usd ?? null, tier: tier.name ?? tier.id ?? null, concurrency_limit: con.limit ?? null, concurrency_in_use: con.in_use ?? null, checked_at: balanceTime() };
  } catch { return { ok: false, error: 'bf16.ai could not be reached.', checked_at: balanceTime() }; }
}
async function validateBf16Key(base, key) {
  let r;
  try {
    r = await fetch(base.replace(/\/$/, '') + '/models', { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'User-Agent': 'Bf16Tech-Chat' }, signal: AbortSignal.timeout(10000) });
  } catch { fail(502, 'bf16.ai could not be reached to verify the API key.'); }
  await r.text();
  if (!r.ok) fail(400, r.status === 401 ? 'bf16.ai rejected the API key.' : `bf16.ai rejected the account check (HTTP ${r.status}).`);
}
seedProviderSettings();
const maskEmail = e => { if (!e) return ''; const [a, b] = String(e).split('@'); return b === undefined ? '***' : (a ? a[0] : '') + '***@' + b; };
function newRefCode() {
  for (;;) { const code = randomBytes(4).toString('hex'); if (!q('SELECT 1 FROM users WHERE ref_code=?').get(code)) return code; }
}
function newVoucherCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = Array.from(randomBytes(12), b => A[b % 32]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}
function cleanVoucher(v) {
  const s = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 12 ? `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}` : '';
}
function csv(res, name, head, rows) {
  const cell = v => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s; };
  const text = '\uFEFF' + [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  res.end(text);
  return true;
}

async function hashPass(p) { const salt = randomBytes(16); return salt.toString('hex') + ':' + (await scrypt(p, salt, 64)).toString('hex'); }
async function checkPass(p, stored) {
  const [salt, h] = (stored || `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':');
  return timingSafeEqual(await scrypt(p, Buffer.from(salt, 'hex'), 64), Buffer.from(h, 'hex')) && !!stored;
}
const passRule = p => { if (typeof p !== 'string' || p.length < 8 || p.length > 200) fail(400, 'Password must be at least 8 characters.'); return p; };

const hits = new Map();
function limit(key, max, ms) {
  const now = Date.now(); let h = hits.get(key);
  if (!h || h.until < now) hits.set(key, h = { n: 0, until: now + ms });
  if (++h.n > max) fail(429, 'Too many attempts. Please wait a little and try again.');
}
setInterval(() => {
  const now = Date.now();
  for (const [k, h] of hits) if (h.until < now) hits.delete(k);
  q('DELETE FROM sessions WHERE expires<?').run(now);
}, 600_000).unref();

const ip = req => env.TRUST_PROXY === '1' ? (req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;
async function body(req, max) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) fail(415, 'Expected JSON.');
  const parts = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) fail(413, 'That is too large to send.'); parts.push(c); }
  try { const j = JSON.parse(Buffer.concat(parts).toString() || '{}'); if (j && typeof j === 'object') return j; } catch {}
  fail(400, 'Invalid request.');
}
const send = (res, data, status = 200, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(data)); };
const cookie = (v, age) => `sid=${v}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${SECURE ? '; Secure' : ''}`;
const sidOf = req => /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
function userOf(req) {
  const sid = sidOf(req); if (!sid) return null;
  const u = q('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?').get(sha(sid), Date.now());
  return u && !u.suspended ? u : null;
}
function login(res, userId) {
  const t = randomBytes(32).toString('hex');
  q('INSERT INTO sessions VALUES(?,?,?)').run(sha(t), userId, Date.now() + PERIOD);
  send(res, { ok: true }, 200, { 'Set-Cookie': cookie(t, 30 * 86400) });
}

// ---- Plans and limits
const publicPlan = p => ({ id: p.id, name: p.name, price: p.price, modes: p.modes.split(','), web: !!p.web, images: !!p.images, api: !!p.api, description: p.description });
function planOf(u) {
  const active = u.plan_id === 1 || (u.plan_expires && u.plan_expires > Date.now());
  return q('SELECT * FROM plans WHERE id=?').get(active ? u.plan_id : 1);
}
function allowance(u) {
  const plan = planOf(u), now = Date.now();
  const start = u.period_start + Math.floor((now - u.period_start) / PERIOD) * PERIOD;
  const used = q('SELECT COALESCE(SUM(cost),0) c FROM usage WHERE user_id=? AND created>=?').get(u.id, start).c;
  return { plan, used, left: plan.budget - used, resets: start + PERIOD };
}
function record(userId, model, usage, source = 'web') {
  const p = PRICE[model], hit = usage.prompt_cache_hit_tokens || 0, input = usage.prompt_tokens || 0, output = usage.completion_tokens || 0;
  const cost = Math.ceil(hit * p.hit + Math.max(0, input - hit) * p.miss + output * p.out);
  q('INSERT INTO usage(user_id,model,input,output,cost,created,source) VALUES(?,?,?,?,?,?,?)').run(userId, model, input, output, cost, Date.now(), source);
}

// ---- AI providers (DeepSeek standard routes and bf16.ai uncensored routes)
let lastProviderError = null;
async function providerChat(name, payload, signal) {
  const provider = providerSettings(name);
  if (!provider?.key) { lastProviderError = { at: Date.now(), text: `No ${provider?.name || name} API key configured.` }; fail(503, 'The assistant is not connected yet. Please try again later.'); }
  let r;
  try {
    r = await fetch(provider.api + '/chat/completions', { method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.key}`, ...provider.headers }, body: JSON.stringify(payload) });
  } catch (e) {
    if (signal?.aborted) throw e;
    lastProviderError = { at: Date.now(), text: `Could not reach ${provider.name}: ` + (e.cause?.code || e.message) };
    fail(502, 'The assistant could not be reached. Please try again.');
  }
  if (r.ok) return r;
  const text = (await r.text()).slice(0, 400);
  lastProviderError = { at: Date.now(), text: `${provider.name} ${r.status}: ${text}` };
  console.error(lastProviderError.text);
  if (r.status === 400 && /risk/i.test(text)) fail(400, 'This message was declined by the content filter. Please rephrase it.');
  if (r.status === 429 || r.status === 503) fail(503, 'The assistant is very busy. Please try again in a moment.');
  fail(502, 'The assistant is temporarily unavailable. Please try again later.');
}
async function* sse(r) {
  const dec = new TextDecoder(); let buf = '';
  for await (const c of r.body) {
    buf += dec.decode(c, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') return;
      yield JSON.parse(d);
    }
  }
}

const running = new Map(); // user id -> { ctrl, chatId }
function toApi(m, vision, web) {
  if (m.role === 'assistant') {
    const out = { role: 'assistant', content: m.content };
    if (web && m.reasoning) out.reasoning_content = m.reasoning;
    if (web && m.tools) out.server_tool_calls = parse(m.tools);
    return out;
  }
  let text = m.content;
  for (const f of parse(m.files) || []) text += `\n\n[Attached file: ${f.name}]\n${f.text}`;
  const images = parse(m.images) || [];
  if (!images.length) return { role: 'user', content: text };
  if (!vision) return { role: 'user', content: text + '\n\n[An image was attached here, but this model cannot view images.]' };
  return { role: 'user', content: [...images.map(url => ({ type: 'image_url', image_url: { url } })), { type: 'text', text: text || 'Please look at this image.' }] };
}

async function chat(req, res, u) {
  const b = await body(req, 12_000_000);
  limit('chat' + u.id, 20, 60_000);
  if (running.has(u.id)) fail(409, 'Please wait for the current answer to finish, or stop it first.');
  const mode = Object.hasOwn(MODES, b.mode) ? MODES[b.mode] : fail(400, 'Unknown model.');
  const { plan, left } = allowance(u);
  if (!plan.modes.split(',').includes(b.mode)) fail(402, 'This model is not included in your plan. Upgrade to use it.');
  const web = !!b.web && mode.web;
  if (web && !plan.web) fail(402, 'Web search is not included in your plan. Upgrade to use it.');

  let c = null, history = [], user = null, replaceId = null, dropFrom = null;
  if (b.chatId) {
    c = q('SELECT * FROM chats WHERE id=? AND user_id=?').get(String(b.chatId), u.id) || fail(404, 'Chat not found.');
    history = q('SELECT * FROM messages WHERE chat_id=? ORDER BY id').all(c.id);
  }
  if (b.regenerate) {
    if (history.at(-1)?.role === 'assistant') replaceId = history.pop().id;
    if (history.at(-1)?.role !== 'user') fail(400, 'There is nothing to answer again.');
  } else {
    let kept = {};
    if (b.editId) {
      const i = history.findIndex(m => m.id === b.editId && m.role === 'user');
      if (i < 0) fail(404, 'Message not found.');
      kept = history[i]; dropFrom = kept.id; history = history.slice(0, i);
    }
    const content = typeof b.content === 'string' ? b.content.trim() : '';
    const images = b.images ?? parse(kept.images) ?? [], files = b.files ?? parse(kept.files) ?? [];
    if (!Array.isArray(images) || images.length > 4 || images.some(i => typeof i !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(i))) fail(400, 'You can attach up to 4 images (PNG, JPEG, WebP or GIF).');
    if (!Array.isArray(files) || files.length > 5 || files.some(f => typeof f?.name !== 'string' || typeof f?.text !== 'string')) fail(400, 'You can attach up to 5 text files.');
    if (content.length + files.reduce((n, f) => n + f.text.length, 0) > 100_000) fail(400, 'That message is too long. Please shorten it or split it up.');
    if (!content && !images.length && !files.length) fail(400, 'Write a message first.');
    if (images.length && !plan.images) fail(402, 'Images are not included in your plan.');
    if (images.length && !mode.vision) fail(400, 'This model cannot view images. Switch to Fast or Thinking.');
    user = { role: 'user', content, images: images.length ? JSON.stringify(images) : null, files: files.length ? JSON.stringify(files.map(f => ({ name: f.name.slice(0, 200), text: f.text }))) : null };
  }
  const all = user ? [...history, user] : history;
  const size = m => m.content.length + (m.files?.length || 0) + (m.images ? 4000 * parse(m.images).length : 0);
  let total = size(all.at(-1)), from = all.length - 1;
  while (from > 0 && total + size(all[from - 1]) <= HISTORY_CHARS) total += size(all[--from]);
  while (from < all.length - 1 && all[from].role !== 'user') from++;
  const price = PRICE[mode.model], estIn = Math.ceil(total / 3) + 300;
  const maxOut = Math.min(mode.max, Math.floor((left - estIn * price.miss) / price.out));
  if (maxOut < 300) fail(402, 'You have used your plan allowance for this period, or this chat is too long for what is left. Upgrade, or start a new chat.');

  // Everything is valid: save the question
  const isNew = !c, now = Date.now(), id = c?.id || randomUUID();
  if (isNew) q('INSERT INTO chats VALUES(?,?,?,?)').run(id, u.id, (user.content || 'New chat').replace(/\s+/g, ' ').slice(0, 60), now);
  if (dropFrom) q('DELETE FROM messages WHERE chat_id=? AND id>=?').run(id, dropFrom);
  let userId = null;
  if (user) userId = Number(q('INSERT INTO messages(chat_id,role,content,images,files,created) VALUES(?,?,?,?,?,?)').run(id, 'user', user.content, user.images, user.files, now).lastInsertRowid);
  q('UPDATE chats SET updated=? WHERE id=?').run(now, id);

  const ctrl = new AbortController(); running.set(u.id, { ctrl, chatId: id });
  const timer = setTimeout(() => ctrl.abort(), 15 * 60_000);
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  const emit = o => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
  // If the customer closes the page the answer still finishes and is saved.
  emit({ type: 'start', chatId: id, userId });
  let text = '', reasoning = '', usage = null, note = null, sources = null, tools = null, started = false, error = null;
  try {
    const payload = {
      model: mode.model, stream: true, stream_options: { include_usage: true }, max_tokens: maxOut,
      messages: [{ role: 'system', content: fill(setting('system_prompt')) }, ...all.slice(from).map(m => toApi(m, mode.vision, web))]
    };
    if (mode.provider === 'deepseek') payload.thinking = { type: mode.thinking ? 'enabled' : 'disabled' };
    else { payload.reasoning_effort = mode.thinking ? 'high' : 'off'; payload.user = sha('chatai-' + u.id).slice(0, 32); }
    if (web) payload.tools = [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }];
    const r = await providerChat(mode.provider, payload, ctrl.signal); started = true;
    for await (const ev of sse(r)) {
      if (ev.usage) usage = ev.usage;
      if (ev.error) { lastProviderError = { at: Date.now(), text: JSON.stringify(ev.error).slice(0, 400) }; fail(502, 'The answer was interrupted. Please try again.'); }
      const ch = ev.choices?.[0]; if (!ch) continue;
      const d = ch.delta || {};
      if (d.reasoning_content) { reasoning += d.reasoning_content; emit({ type: 'think', text: d.reasoning_content }); }
      if (d.content) { text += d.content; emit({ type: 'text', text: d.content }); }
      const te = ch.server_tool_event;
      if (te?.type === 'call_started') { const a = te.action || {}; emit({ type: 'status', text: a.queries ? `Searching: ${a.queries.join(', ')}` : `Reading: ${a.url || 'a page'}` }); }
      if (d.server_tool_calls) tools = d.server_tool_calls;
      if (d.annotations) {
        const seen = new Map();
        for (const a of d.annotations) { const x = a.url_citation; if (x && /^https?:\/\//.test(x.url)) seen.set(x.url, { url: x.url, title: x.title || x.url }); }
        if (seen.size) sources = [...seen.values()];
      }
      if (ch.finish_reason === 'length') note = 'The answer reached its length limit. Ask to continue.';
      if (ch.finish_reason === 'content_filter') note = 'This answer was stopped by the content filter.';
    }
  } catch (e) {
    if (ctrl.signal.aborted) note = 'Stopped.';
    else { error = e instanceof HttpError ? e.message : 'The answer was interrupted. Please try again.'; if (!(e instanceof HttpError)) console.error(e); if (text) note = 'This answer was interrupted.'; }
  }
  try {
    // A stopped answer has no usage report, so estimate it on the high side.
    if (started) record(u.id, mode.model, usage || { prompt_tokens: estIn, completion_tokens: Math.ceil((text.length + reasoning.length) / 3) });
    let msgId = null;
    const chatExists = q('SELECT 1 FROM chats WHERE id=?').get(id);
    if (chatExists && (text || (note && !error))) {
      if (replaceId) q('DELETE FROM messages WHERE id=?').run(replaceId);
      msgId = Number(q('INSERT INTO messages(chat_id,role,content,reasoning,sources,tools,note,created) VALUES(?,?,?,?,?,?,?,?)')
        .run(id, 'assistant', text, reasoning || null, sources && JSON.stringify(sources), tools && JSON.stringify(tools), note, Date.now()).lastInsertRowid);
    }
    if (error) emit({ type: 'error', text: error });
    emit({ type: 'done', id: msgId, note, sources });
    if (isNew && text && chatExists) {
      const t = await makeTitle(u.id, user.content, text).catch(() => null);
      if (t) { q('UPDATE chats SET title=? WHERE id=?').run(t, id); emit({ type: 'title', title: t }); }
    }
  } catch (e) { console.error(e); }
  finally { clearTimeout(timer); running.delete(u.id); res.end(); }
}
async function makeTitle(userId, question, answer) {
  const r = await providerChat('deepseek', { model: 'deepseek-flash', thinking: { type: 'disabled' }, max_tokens: 30, messages: [
    { role: 'system', content: 'Write a title of 2 to 6 words for this conversation, in its language. Reply with the title only, no quotes.' },
    { role: 'user', content: `${question.slice(0, 800)}\n---\n${answer.slice(0, 400)}` }] }, AbortSignal.timeout(15_000));
  const j = await r.json(); if (j.usage) record(userId, 'deepseek-flash', j.usage);
  return (j.choices?.[0]?.message?.content || '').replace(/["\n#*]/g, '').trim().slice(0, 80) || null;
}

// ---- Customer API (OpenAI-compatible)
function apiKeyOf(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || '').trim());
  if (!m) return null;
  const k = q('SELECT * FROM api_keys WHERE hash=?').get(sha(m[1]));
  if (!k) return null;
  const u = q('SELECT * FROM users WHERE id=?').get(k.user_id);
  if (!u || u.suspended) return null;
  q('UPDATE api_keys SET last_used=? WHERE id=?').run(Date.now(), k.id);
  return { key: k, user: u };
}
const apiFail = (res, status, message, type) => send(res, { error: { message, type } }, status);
const apiType = s => s === 401 ? 'authentication_error' : s === 402 ? 'insufficient_quota' : s === 403 ? 'permission_error' : s === 429 ? 'rate_limit_error' : s === 400 ? 'invalid_request_error' : 'server_error';
function apiUsage(usage, estIn, text) {
  const prompt = usage?.prompt_tokens ?? estIn, completion = usage?.completion_tokens ?? Math.ceil((text || '').length / 3);
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: usage?.total_tokens ?? prompt + completion };
}
async function apiChat(req, res) {
  try {
    const auth = apiKeyOf(req);
    if (!auth) return apiFail(res, 401, 'Invalid or missing API key. Send it as: Authorization: Bearer sk-...', 'authentication_error');
    if (setting('api_open') !== '1') return apiFail(res, 403, 'API access is turned off.', 'permission_error');
    limit('api' + auth.user.id, 120, 60_000);
    const b = await body(req, 1_000_000);
    const modeName = MODEL_ALIAS[String(b.model || '').toLowerCase()];
    if (!modeName) return apiFail(res, 400, 'Unknown model. Use fast, think or pro.', 'invalid_request_error');
    const mode = MODES[modeName], u = auth.user, plan = planOf(u);
    if (!plan.api) return apiFail(res, 402, 'API access is not included in your plan.', 'insufficient_quota');
    if (!plan.modes.split(',').includes(modeName)) return apiFail(res, 402, 'This model is not included in your plan.', 'insufficient_quota');
    if (!Array.isArray(b.messages) || !b.messages.length || b.messages.length > 100) return apiFail(res, 400, 'messages must be a non-empty array of up to 100 messages.', 'invalid_request_error');
    let totalChars = 0;
    const messages = b.messages.map(m => {
      if (!m || typeof m !== 'object' || !['system', 'user', 'assistant'].includes(m.role)) fail(400, 'Each message needs a role of system, user or assistant.');
      let content = m.content;
      if (Array.isArray(content)) content = content.map(p => typeof p === 'string' ? p : p?.type === 'text' && typeof p.text === 'string' ? p.text : '').join('');
      if (typeof content !== 'string') fail(400, 'Each message needs text content.');
      totalChars += content.length;
      return { role: m.role, content };
    });
    if (totalChars > 100_000) fail(400, 'The messages are too long. Keep them under 100,000 characters.');
    const { left } = allowance(u), price = PRICE[mode.model];
    const requested = b.max_tokens == null ? Math.min(mode.max, 4096) : Number(b.max_tokens);
    if (!Number.isFinite(requested) || requested < 1) fail(400, 'max_tokens must be a positive number.');
    const estIn = Math.ceil(totalChars / 3) + 50;
    const maxOut = Math.min(mode.max, Math.floor(requested), Math.floor((left - estIn * price.miss) / price.out));
    if (maxOut < 1) fail(402, 'You have used your plan allowance for this period. Upgrade or wait for it to reset.');
    const payload = { model: mode.model, stream: !!b.stream, max_tokens: maxOut, messages };
    if (mode.provider === 'deepseek') payload.thinking = { type: mode.thinking ? 'enabled' : 'disabled' };
    else { payload.reasoning_effort = mode.thinking ? 'high' : 'off'; payload.user = sha('chatai-' + u.id).slice(0, 32); }
    if (typeof b.temperature === 'number' && Number.isFinite(b.temperature) && b.temperature >= 0 && b.temperature <= 2) payload.temperature = b.temperature;
    if (b.stream) payload.stream_options = { include_usage: true };
    if (!b.stream) {
      const r = await providerChat(mode.provider, payload, AbortSignal.timeout(15 * 60_000));
      const j = await r.json();
      const choice = j.choices?.[0] || {}, msg = choice.message || {}, content = typeof msg.content === 'string' ? msg.content : '';
      record(u.id, mode.model, j.usage || { prompt_tokens: estIn, completion_tokens: Math.ceil(content.length / 3) }, 'api');
      return send(res, {
        id: 'chatcmpl-' + randomUUID(), object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: mode.model,
        choices: [{ index: 0, message: { role: 'assistant', content, ...(msg.reasoning_content ? { reasoning_content: msg.reasoning_content } : {}) }, finish_reason: choice.finish_reason || 'stop' }],
        usage: apiUsage(j.usage, estIn, content)
      });
    }
    const r = await providerChat(mode.provider, payload, AbortSignal.timeout(15 * 60_000));
    const id = 'chatcmpl-' + randomUUID(), created = Math.floor(Date.now() / 1000);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const w = o => { if (!res.destroyed && !res.writableEnded) res.write('data: ' + JSON.stringify(o) + '\n\n'); };
    const chunk = (delta, finish = null, extra = {}) => ({ id, object: 'chat.completion.chunk', created, model: mode.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });
    w(chunk({ role: 'assistant' }));
    let text = '', reasoning = '', usage = null, finish = 'stop', failed = false;
    try {
      for await (const ev of sse(r)) {
        if (ev.usage) usage = ev.usage;
        if (ev.error) fail(502, 'The answer was interrupted. Please try again.');
        const ch = ev.choices?.[0]; if (!ch) continue;
        const d = ch.delta || {};
        if (d.reasoning_content) { reasoning += d.reasoning_content; w(chunk({ reasoning_content: d.reasoning_content })); }
        if (d.content) { text += d.content; w(chunk({ content: d.content })); }
        if (ch.finish_reason) finish = ch.finish_reason === 'length' ? 'length' : ch.finish_reason === 'content_filter' ? 'content_filter' : 'stop';
      }
    } catch (e) {
      failed = true;
      w({ error: { message: e instanceof HttpError ? e.message : 'The answer was interrupted. Please try again.', type: 'server_error' } });
    } finally {
      record(u.id, mode.model, usage || { prompt_tokens: estIn, completion_tokens: Math.ceil((text.length + reasoning.length) / 3) }, 'api');
    }
    if (!failed) w(chunk({}, finish, { usage: apiUsage(usage, estIn, text + reasoning) }));
    res.write('data: [DONE]\n\n');
    return res.end();
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch {} return; }
    if (e instanceof HttpError) return apiFail(res, e.status, e.message, apiType(e.status));
    console.error(e);
    return apiFail(res, 500, 'Something went wrong. Please try again.', 'server_error');
  }
}

// ---- Routes
const SETTINGS = ['brand', 'tagline', 'accent', 'currency', 'contact', 'signup_open', 'payment_instructions', 'system_prompt', 'terms', 'privacy', 'reseller_apply_open', 'reseller_commission', 'reseller_payout_min', 'api_open'];
const plans = () => q('SELECT * FROM plans ORDER BY id').all();
function activate(userId, planId, days) {
  const u = q('SELECT * FROM users WHERE id=?').get(userId) || fail(404, 'Customer not found.');
  if (!q('SELECT 1 FROM plans WHERE id=?').get(planId)) fail(400, 'Unknown plan.');
  const now = Date.now(), renew = planId !== 1 && u.plan_id === planId && u.plan_expires > now;
  q('UPDATE users SET plan_id=?, plan_expires=?, period_start=? WHERE id=?')
    .run(planId, planId === 1 ? null : (renew ? u.plan_expires : now) + days * DAY, renew || planId === 1 ? u.period_start : now, userId);
}
function resellerTotals(userId) {
  const earned = q('SELECT COALESCE(SUM(amount),0) s FROM commissions WHERE reseller_id=?').get(userId).s;
  const paid = q("SELECT COALESCE(SUM(amount),0) s FROM payouts WHERE user_id=? AND status='paid'").get(userId).s;
  const pending = q("SELECT COALESCE(SUM(amount),0) s FROM payouts WHERE user_id=? AND status='pending'").get(userId).s;
  return { earned: round2(earned), paid: round2(paid), pending: round2(pending), available: round2(Math.max(0, earned - paid - pending)) };
}
const routes = {
  'GET /api/config': (req, res) => send(res, { brand: setting('brand'), tagline: setting('tagline'), accent: setting('accent'), currency: setting('currency'), signupOpen: setting('signup_open') === '1', plans: plans().map(publicPlan), firstRun: !q('SELECT 1 FROM users').get(),
    apiOpen: setting('api_open') === '1', reseller: { open: setting('reseller_apply_open') === '1', commission: Number(setting('reseller_commission') || 0), payoutMin: Number(setting('reseller_payout_min') || 0) } }),
  'GET /api/legal': (req, res) => send(res, { terms: fill(setting('terms')), privacy: fill(setting('privacy')) }),
  'GET /api/v1/models': (req, res) => {
    const auth = apiKeyOf(req);
    if (!auth) return apiFail(res, 401, 'Invalid or missing API key.', 'authentication_error');
    send(res, { object: 'list', data: Object.keys(MODES).map(id => ({ id, object: 'model', owned_by: setting('brand') || 'ai-platform' })) });
  },
  'POST /api/v1/chat/completions': apiChat,
  'POST /api/signup': async (req, res) => {
    limit('signup' + ip(req), 10, 3600_000);
    const b = await body(req, 10_000);
    const email = str(b.email, 200, 'Email').toLowerCase(), name = str(b.name, 80, 'Name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid email address.');
    if (!b.accept) fail(400, 'Please accept the terms and privacy policy.');
    const pass = await hashPass(passRule(b.password));
    const first = !q('SELECT 1 FROM users').get();
    if (!first && setting('signup_open') !== '1') fail(403, 'New sign-ups are closed at the moment.');
    if (q('SELECT 1 FROM users WHERE email=?').get(email)) fail(409, 'An account with this email already exists.');
    const ref = typeof b.ref === 'string' ? b.ref.trim().toLowerCase() : '';
    const referrer = ref ? q('SELECT id FROM users WHERE ref_code=? AND reseller=1').get(ref) : null;
    const now = Date.now();
    const id = Number(q('INSERT INTO users(email,name,pass,role,plan_id,plan_expires,period_start,created,ref_code,referred_by) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(email, name, pass, first ? 'admin' : 'user', first ? 3 : 1, first ? now + 3650 * DAY : null, now, now, newRefCode(), first ? null : (referrer?.id ?? null)).lastInsertRowid);
    login(res, id);
  },
  'POST /api/login': async (req, res) => {
    const b = await body(req, 10_000), email = str(b.email, 200, 'Email').toLowerCase();
    limit('login' + ip(req), 30, 900_000); limit('login' + email, 10, 900_000);
    const u = q('SELECT * FROM users WHERE email=?').get(email);
    if (!await checkPass(String(b.password || '').slice(0, 200), u?.pass)) fail(401, 'Email or password is incorrect.');
    if (u.suspended) fail(403, 'This account is suspended. Please contact support.');
    login(res, u.id);
  },
  'POST /api/logout': (req, res) => { const s = sidOf(req); if (s) q('DELETE FROM sessions WHERE token=?').run(sha(s)); send(res, { ok: true }, 200, { 'Set-Cookie': cookie('', 0) }); }
};
const userRoutes = {
  'GET /api/me': (req, res, u) => {
    const a = allowance(u);
    send(res, { id: u.id, name: u.name, email: u.email, admin: u.role === 'admin', plan: publicPlan(a.plan), expires: a.plan.id === 1 ? null : u.plan_expires, usedPercent: a.plan.budget ? Math.min(100, Math.round(a.used / a.plan.budget * 100)) : 100, resets: a.resets,
      pending: q("SELECT p.reference, pl.name plan FROM payments p JOIN plans pl ON pl.id=p.plan_id WHERE p.user_id=? AND p.status='pending'").get(u.id) || null,
      reseller: !!u.reseller, resellerPending: !!q("SELECT 1 FROM reseller_applications WHERE user_id=? AND status='pending'").get(u.id), refCode: u.ref_code });
  },
  'GET /api/chats': (req, res, u) => send(res, q('SELECT id,title,updated FROM chats WHERE user_id=? ORDER BY updated DESC LIMIT 500').all(u.id)),
  'GET /api/search': (req, res, u, m, url) => {
    const t = '%' + (url.searchParams.get('q') || '').slice(0, 100).replace(/[\\%_]/g, '\\$&') + '%';
    send(res, q("SELECT id,title,updated FROM chats c WHERE user_id=? AND (title LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM messages WHERE chat_id=c.id AND content LIKE ? ESCAPE '\\')) ORDER BY updated DESC LIMIT 50").all(u.id, t, t));
  },
  'POST /api/chat': chat,
  'POST /api/stop': (req, res, u) => { running.get(u.id)?.ctrl.abort(); send(res, { ok: true }); },
  'GET /api/payment-info': (req, res) => send(res, { instructions: fill(setting('payment_instructions')) }),
  'POST /api/payments': async (req, res, u) => {
    const b = await body(req, 5000), p = q('SELECT * FROM plans WHERE id=? AND price>0').get(Number(b.planId) || 0) || fail(400, 'Unknown plan.');
    if (q("SELECT 1 FROM payments WHERE user_id=? AND status='pending'").get(u.id)) fail(409, 'You already have a payment waiting for approval.');
    q('INSERT INTO payments(user_id,email,plan_id,amount,currency,reference,created) VALUES(?,?,?,?,?,?,?)').run(u.id, u.email, p.id, p.price, setting('currency'), str(b.reference, 200, 'Payment reference'), Date.now());
    send(res, { ok: true });
  },
  'GET /api/me/payments': (req, res, u) => send(res, q("SELECT p.id, p.plan_id, pl.name plan, p.amount, p.currency, p.reference, p.status, p.created FROM payments p JOIN plans pl ON pl.id=p.plan_id WHERE p.user_id=? ORDER BY p.id DESC LIMIT 100").all(u.id)),
  'GET /api/me/usage': (req, res, u) => {
    const a = allowance(u), start = a.resets - PERIOD;
    const days = q("SELECT strftime('%Y-%m-%d', created/1000, 'unixepoch') day, COUNT(*) requests FROM usage WHERE user_id=? AND created>=? GROUP BY day ORDER BY day").all(u.id, start);
    const models = q('SELECT model, COUNT(*) requests FROM usage WHERE user_id=? AND created>=? GROUP BY model ORDER BY requests DESC').all(u.id, start);
    send(res, { resets: a.resets, usedPercent: a.plan.budget ? Math.min(100, Math.round(a.used / a.plan.budget * 100)) : 100, requests: days.reduce((n, d) => n + d.requests, 0), days, models });
  },
  'GET /api/keys': (req, res, u) => send(res, q('SELECT id,name,prefix,created,last_used FROM api_keys WHERE user_id=? ORDER BY id DESC').all(u.id)),
  'POST /api/keys': async (req, res, u) => {
    if (setting('api_open') !== '1') fail(403, 'API access is turned off at the moment.');
    const b = await body(req, 5000), name = str(b.name, 60, 'Key name');
    if (q('SELECT COUNT(*) n FROM api_keys WHERE user_id=?').get(u.id).n >= 10) fail(400, 'You can have up to 10 API keys. Revoke one first.');
    const key = 'sk-' + randomBytes(24).toString('hex');
    const r = q('INSERT INTO api_keys(user_id,name,prefix,hash,created) VALUES(?,?,?,?,?)').run(u.id, name, key.slice(0, 11), sha(key), Date.now());
    send(res, { ok: true, id: Number(r.lastInsertRowid), name, prefix: key.slice(0, 11), key });
  },
  'POST /api/keys/revoke': async (req, res, u) => {
    const b = await body(req, 2000);
    const r = q('DELETE FROM api_keys WHERE id=? AND user_id=?').run(Number(b.id) || 0, u.id);
    if (!r.changes) fail(404, 'API key not found.');
    send(res, { ok: true });
  },
  'POST /api/vouchers/redeem': async (req, res, u) => {
    limit('voucher' + u.id, 10, 600_000);
    const b = await body(req, 2000), code = cleanVoucher(b.code);
    if (!code) fail(400, 'Enter a valid voucher code.');
    const v = q('SELECT * FROM vouchers WHERE code=?').get(code) || fail(404, 'Voucher code not found.');
    if (v.revoked) fail(400, 'This voucher has been revoked.');
    if (v.redeemed) fail(409, 'This voucher has already been used.');
    if (v.expires && v.expires < Date.now()) fail(400, 'This voucher has expired.');
    const r = q('UPDATE vouchers SET redeemed_by=?, redeemed=? WHERE id=? AND redeemed IS NULL').run(u.id, Date.now(), v.id);
    if (!r.changes) fail(409, 'This voucher has already been used.');
    activate(u.id, v.plan_id, v.days);
    send(res, { ok: true, plan: q('SELECT name FROM plans WHERE id=?').get(v.plan_id).name, days: v.days });
  },
  'POST /api/reseller/apply': async (req, res, u) => {
    limit('resapp' + u.id, 5, 3600_000);
    if (u.reseller) fail(409, 'You are already a reseller.');
    if (setting('reseller_apply_open') !== '1') fail(403, 'Reseller applications are closed at the moment.');
    const b = await body(req, 5000);
    if (q("SELECT 1 FROM reseller_applications WHERE user_id=? AND status='pending'").get(u.id)) fail(409, 'You already have an application waiting for review.');
    const message = typeof b.message === 'string' ? b.message.trim().slice(0, 1000) : '';
    q('INSERT INTO reseller_applications(user_id,message,status,created) VALUES(?,?,?,?)').run(u.id, message, 'pending', Date.now());
    send(res, { ok: true });
  },
  'GET /api/reseller': (req, res, u) => {
    const config = { open: setting('reseller_apply_open') === '1', commission: Number(setting('reseller_commission') || 0), payoutMin: Number(setting('reseller_payout_min') || 0) };
    const application = q('SELECT id,message,status,created FROM reseller_applications WHERE user_id=? ORDER BY id DESC LIMIT 1').get(u.id) || null;
    if (!u.reseller) return send(res, { reseller: false, application, config });
    const refs = q('SELECT id,name,email,plan_id,plan_expires,period_start,suspended,created FROM users WHERE referred_by=? ORDER BY id DESC LIMIT 200').all(u.id);
    const referrals = refs.map(x => ({ id: x.id, name: x.name, email: maskEmail(x.email), joined: x.created, plan: planOf(x).name, suspended: !!x.suspended }));
    const referralsCount = q('SELECT COUNT(*) n FROM users WHERE referred_by=?').get(u.id).n;
    const paying = q('SELECT COUNT(DISTINCT buyer_id) n FROM commissions WHERE reseller_id=?').get(u.id).n;
    const totals = resellerTotals(u.id);
    const commissions = q(`SELECT c.id,c.amount,c.rate,c.created,p.reference,pl.name plan,us.name buyer,us.email buyer_email
      FROM commissions c LEFT JOIN payments p ON p.id=c.payment_id LEFT JOIN plans pl ON pl.id=p.plan_id LEFT JOIN users us ON us.id=c.buyer_id
      WHERE c.reseller_id=? ORDER BY c.id DESC LIMIT 100`).all(u.id).map(c => ({ ...c, buyer_email: maskEmail(c.buyer_email || '') }));
    const payouts = q('SELECT id,amount,method,details,status,note,created,handled FROM payouts WHERE user_id=? ORDER BY id DESC LIMIT 100').all(u.id);
    send(res, {
      reseller: true, application, config, code: u.ref_code, link: `${PUBLIC_URL}/?ref=${encodeURIComponent(u.ref_code)}`, commission: u.commission,
      stats: { referrals: referralsCount, paying, ...totals }, referrals, commissions, payouts
    });
  },
  'POST /api/reseller/payout': async (req, res, u) => {
    if (!u.reseller) fail(403, 'Only approved resellers can request payouts.');
    const b = await body(req, 5000);
    const amount = round2(b.amount);
    if (!Number.isFinite(amount) || amount <= 0) fail(400, 'Enter a payout amount.');
    const method = str(b.method, 60, 'Payout method'), details = str(b.details, 400, 'Payout details');
    const min = Number(setting('reseller_payout_min') || 0);
    if (amount + 1e-9 < min) fail(400, `The minimum payout is ${min}.`);
    if (q("SELECT 1 FROM payouts WHERE user_id=? AND status='pending'").get(u.id)) fail(409, 'You already have a payout request waiting for approval.');
    const { available } = resellerTotals(u.id);
    if (amount > available + 1e-9) fail(400, 'That is more than your available balance.');
    q('INSERT INTO payouts(user_id,amount,method,details,status,created) VALUES(?,?,?,?,?,?)').run(u.id, amount, method, details, 'pending', Date.now());
    send(res, { ok: true });
  },
  'POST /api/password': async (req, res, u) => {
    limit('pw' + u.id, 10, 900_000);
    const b = await body(req, 5000);
    if (!await checkPass(String(b.current || '').slice(0, 200), u.pass)) fail(400, 'Your current password is incorrect.');
    q('UPDATE users SET pass=? WHERE id=?').run(await hashPass(passRule(b.password)), u.id);
    q('DELETE FROM sessions WHERE user_id=? AND token<>?').run(u.id, sha(sidOf(req)));
    send(res, { ok: true });
  },
  'POST /api/delete-account': async (req, res, u) => {
    limit('pw' + u.id, 10, 900_000);
    const b = await body(req, 5000);
    if (u.role === 'admin') fail(400, 'The admin account cannot be deleted here.');
    if (!await checkPass(String(b.password || '').slice(0, 200), u.pass)) fail(400, 'Your password is incorrect.');
    running.get(u.id)?.ctrl.abort();
    q("UPDATE payments SET email='deleted account' WHERE user_id=?").run(u.id);
    q('DELETE FROM users WHERE id=?').run(u.id);
    send(res, { ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
  }
};
const adminRoutes = {
  'GET /api/admin/providers': async (req, res) => {
    const deepseek = providerAccountView('deepseek'), bf16 = providerAccountView('bf16');
    const [dsBalance, bfBalance] = await Promise.all([deepseekBalance(deepseek.base_url, deepseek.api_key), bf16Balance(bf16.base_url, bf16.api_key)]);
    deepseek.balance = dsBalance; bf16.balance = bfBalance;
    send(res, { deepseek, bf16, routes: [...providerRoutes('deepseek'), ...providerRoutes('bf16')], keySet: !!(deepseek.has_key && bf16.has_key) });
  },
  'POST /api/admin/providers/deepseek': async (req, res) => {
    const b = await body(req, 10_000), base = deepseekBase(b.base_url);
    const key = typeof b.api_key === 'string' ? b.api_key.trim() : '';
    if (key && (key.length < 20 || key.length > 2048 || /\s/.test(key))) fail(400, 'Enter the DeepSeek main account API key.');
    if (!key && !providerSettings('deepseek').key) fail(400, 'Enter the DeepSeek main account API key.');
    if (key) setSetting('provider_deepseek_key', encryptSecret(key));
    setSetting('provider_deepseek_base', base);
    const deepseek = providerAccountView('deepseek');
    deepseek.balance = await deepseekBalance(deepseek.base_url, deepseek.api_key);
    send(res, { ok: true, deepseek });
  },
  'POST /api/admin/providers/deepseek/balance': async (req, res) => {
    const p = providerAccountView('deepseek');
    send(res, { balance: await deepseekBalance(p.base_url, p.api_key) });
  },
  'POST /api/admin/providers/bf16': async (req, res) => {
    const b = await body(req, 10_000), base = bf16Base(b.base_url);
    const key = typeof b.api_key === 'string' ? b.api_key.trim() : '';
    if (key && (key.length < 20 || key.length > 2048 || /\s/.test(key))) fail(400, 'Enter a valid bf16.ai API key.');
    if (!key && !providerSettings('bf16').key) fail(400, 'Enter the bf16.ai API key.');
    if (key) { await validateBf16Key(base, key); setSetting('provider_bf16_key', encryptSecret(key)); }
    const includeCost = b.include_cost === undefined ? setting('provider_bf16_include_cost') !== '0' : !!b.include_cost;
    setSetting('provider_bf16_base', base);
    setSetting('provider_bf16_include_cost', includeCost ? '1' : '0');
    const bf16 = providerAccountView('bf16');
    bf16.balance = await bf16Balance(bf16.base_url, bf16.api_key);
    send(res, { ok: true, bf16 });
  },
  'POST /api/admin/providers/bf16/balance': async (req, res) => {
    const p = providerAccountView('bf16');
    send(res, { balance: await bf16Balance(p.base_url, p.api_key) });
  },
  'GET /api/admin/overview': (req, res) => {
    const since = Date.now() - PERIOD, one = (s, ...a) => q(s).get(...a).n || 0, now = Date.now();
    send(res, {
      users: one('SELECT COUNT(*) n FROM users'), paying: one("SELECT COUNT(*) n FROM users WHERE plan_id<>1 AND plan_expires>? AND role<>'admin'", now),
      answers: one('SELECT COUNT(*) n FROM usage WHERE created>?', since), cost: one('SELECT SUM(cost) n FROM usage WHERE created>?', since) / 1e6,
      revenue: one("SELECT SUM(amount) n FROM payments WHERE status='approved' AND created>?", since),
      revenueAll: one("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status='approved'"),
      resellers: one('SELECT COUNT(*) n FROM users WHERE reseller=1'), referrals: one('SELECT COUNT(*) n FROM users WHERE referred_by IS NOT NULL'),
      commissions: one('SELECT COALESCE(SUM(amount),0) n FROM commissions'), payoutsPaid: one("SELECT COALESCE(SUM(amount),0) n FROM payouts WHERE status='paid'"),
      payoutsPending: one("SELECT COUNT(*) n FROM payouts WHERE status='pending'"), pendingApplications: one("SELECT COUNT(*) n FROM reseller_applications WHERE status='pending'"),
      apiRequests: one("SELECT COUNT(*) n FROM usage WHERE created>? AND source='api'", since),
      vouchersActive: one("SELECT COUNT(*) n FROM vouchers WHERE redeemed IS NULL AND revoked=0 AND (expires IS NULL OR expires>?)", now),
      topPlans: q("SELECT pl.name, COUNT(*) n, COALESCE(SUM(p.amount),0) amount FROM payments p JOIN plans pl ON pl.id=p.plan_id WHERE p.status='approved' AND p.created>? GROUP BY pl.id ORDER BY amount DESC").all(since),
      payments: q("SELECT p.*, pl.name plan FROM payments p JOIN plans pl ON pl.id=p.plan_id ORDER BY p.status='pending' DESC, p.id DESC LIMIT 100").all(),
      plans: plans(), settings: Object.fromEntries(SETTINGS.map(k => [k, setting(k)])),
      keySet: !!(providerSettings('deepseek').key && providerSettings('bf16').key),
      keys: { deepseek: !!providerSettings('deepseek').key, bf16: !!providerSettings('bf16').key }, lastError: lastProviderError
    });
  },
  'GET /api/admin/users': (req, res, u, m, url) => {
    const t = '%' + (url.searchParams.get('q') || '').slice(0, 100) + '%';
    send(res, q('SELECT id,email,name,role,plan_id,plan_expires,period_start,suspended,created,reseller,commission,ref_code,referred_by FROM users WHERE email LIKE ? OR name LIKE ? ORDER BY id DESC LIMIT 200').all(t, t)
      .map(x => { const a = allowance(x); return { ...x, plan: a.plan.name, used: a.used / 1e6, budget: a.plan.budget / 1e6 }; }));
  },
  'POST /api/admin/user': async (req, res, me) => {
    const b = await body(req, 5000), t = q('SELECT * FROM users WHERE id=?').get(Number(b.id) || 0) || fail(404, 'Customer not found.');
    if (b.action === 'plan') { const d = Number(b.days); if (!(d >= 1 && d <= 3650)) fail(400, 'Days must be between 1 and 3650.'); activate(t.id, Number(b.planId), Math.round(d)); return send(res, { ok: true }); }
    if (t.id === me.id) fail(400, 'You cannot do that to your own account.');
    if (b.action === 'suspend') { q('UPDATE users SET suspended=? WHERE id=?').run(b.value ? 1 : 0, t.id); if (b.value) { q('DELETE FROM sessions WHERE user_id=?').run(t.id); running.get(t.id)?.ctrl.abort(); } return send(res, { ok: true }); }
    if (b.action === 'reset') { const p = randomBytes(9).toString('base64url'); q('UPDATE users SET pass=? WHERE id=?').run(await hashPass(p), t.id); q('DELETE FROM sessions WHERE user_id=?').run(t.id); return send(res, { password: p }); }
    if (b.action === 'reseller') {
      const value = b.value ? 1 : 0; let rate = t.commission;
      if (b.commission !== undefined && b.commission !== null && b.commission !== '') {
        rate = Number(b.commission); if (!Number.isFinite(rate) || rate < 0 || rate > 100) fail(400, 'Commission must be between 0 and 100.');
      } else if (value && !t.reseller && !(rate > 0)) rate = Number(setting('reseller_commission') || 0);
      if (value && !t.ref_code) q('UPDATE users SET ref_code=? WHERE id=?').run(newRefCode(), t.id);
      q('UPDATE users SET reseller=?, commission=? WHERE id=?').run(value, rate, t.id);
      return send(res, { ok: true });
    }
    fail(400, 'Unknown action.');
  },
  'GET /api/admin/resellers': (req, res) => {
    const resellers = q('SELECT id,name,email,commission,ref_code,created,suspended FROM users WHERE reseller=1 ORDER BY id DESC').all().map(x => ({
      ...x,
      referrals: q('SELECT COUNT(*) n FROM users WHERE referred_by=?').get(x.id).n,
      ...resellerTotals(x.id)
    }));
    const applications = q('SELECT a.id,a.user_id,a.message,a.status,a.created,u.name,u.email FROM reseller_applications a JOIN users u ON u.id=a.user_id ORDER BY a.status=\'pending\' DESC, a.id DESC LIMIT 100').all();
    const payouts = q('SELECT p.id,p.user_id,p.amount,p.method,p.details,p.status,p.note,p.created,p.handled,u.name,u.email FROM payouts p JOIN users u ON u.id=p.user_id ORDER BY p.status=\'pending\' DESC, p.id DESC LIMIT 100').all();
    send(res, { resellers, applications, payouts, defaultCommission: Number(setting('reseller_commission') || 0), payoutMin: Number(setting('reseller_payout_min') || 0) });
  },
  'POST /api/admin/reseller': async (req, res) => {
    const b = await body(req, 10_000);
    if (b.action === 'approve' || b.action === 'reject') {
      const a = q("SELECT * FROM reseller_applications WHERE id=? AND status='pending'").get(Number(b.id) || 0) || fail(404, 'Application not found or already handled.');
      if (b.action === 'reject') { q("UPDATE reseller_applications SET status='rejected' WHERE id=?").run(a.id); return send(res, { ok: true }); }
      const rate = b.commission == null || b.commission === '' ? Number(setting('reseller_commission') || 0) : Number(b.commission);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) fail(400, 'Commission must be between 0 and 100.');
      const target = q('SELECT * FROM users WHERE id=?').get(a.user_id) || fail(404, 'Customer not found.');
      if (!target.ref_code) q('UPDATE users SET ref_code=? WHERE id=?').run(newRefCode(), target.id);
      q('UPDATE users SET reseller=1, commission=? WHERE id=?').run(rate, target.id);
      q("UPDATE reseller_applications SET status='approved' WHERE id=?").run(a.id);
      return send(res, { ok: true });
    }
    if (b.action === 'set') {
      const target = q('SELECT * FROM users WHERE id=?').get(Number(b.id) || 0) || fail(404, 'Customer not found.');
      const value = b.value ? 1 : 0; let rate = target.commission;
      if (b.commission !== undefined && b.commission !== null && b.commission !== '') {
        rate = Number(b.commission); if (!Number.isFinite(rate) || rate < 0 || rate > 100) fail(400, 'Commission must be between 0 and 100.');
      } else if (value && !target.reseller && !(rate > 0)) rate = Number(setting('reseller_commission') || 0);
      if (value && !target.ref_code) q('UPDATE users SET ref_code=? WHERE id=?').run(newRefCode(), target.id);
      q('UPDATE users SET reseller=?, commission=? WHERE id=?').run(value, rate, target.id);
      return send(res, { ok: true });
    }
    if (b.action === 'payout') {
      const p = q("SELECT * FROM payouts WHERE id=? AND status='pending'").get(Number(b.id) || 0) || fail(404, 'Payout request not found or already handled.');
      q('UPDATE payouts SET status=?, note=?, handled=? WHERE id=?').run(b.approve ? 'paid' : 'rejected', String(b.note || '').slice(0, 300), Date.now(), p.id);
      return send(res, { ok: true });
    }
    fail(400, 'Unknown action.');
  },
  'GET /api/admin/vouchers': (req, res) => {
    const now = Date.now();
    const vouchers = q(`SELECT v.*, pl.name plan, c.email creator_email, r.email redeemer_email FROM vouchers v JOIN plans pl ON pl.id=v.plan_id
      LEFT JOIN users c ON c.id=v.created_by LEFT JOIN users r ON r.id=v.redeemed_by ORDER BY v.id DESC LIMIT 300`).all()
      .map(v => ({ ...v, status: v.revoked ? 'revoked' : v.redeemed ? 'redeemed' : (v.expires && v.expires < now) ? 'expired' : 'active' }));
    const counts = { active: 0, redeemed: 0, revoked: 0, expired: 0 };
    for (const v of vouchers) counts[v.status]++;
    send(res, { vouchers, counts });
  },
  'POST /api/admin/vouchers': async (req, res, me) => {
    const b = await body(req, 10_000);
    if (b.action === 'revoke') {
      const v = q('SELECT * FROM vouchers WHERE id=?').get(Number(b.id) || 0) || fail(404, 'Voucher not found.');
      if (v.redeemed) fail(400, 'This voucher has already been redeemed.');
      q('UPDATE vouchers SET revoked=1 WHERE id=?').run(v.id);
      return send(res, { ok: true });
    }
    const plan = q('SELECT * FROM plans WHERE id=?').get(Number(b.planId) || 0) || fail(400, 'Choose a plan.');
    const days = Math.round(Number(b.days));
    if (!(days >= 1 && days <= 3650)) fail(400, 'Days must be between 1 and 3650.');
    const count = Math.round(Number(b.count || 1));
    if (!(count >= 1 && count <= 50)) fail(400, 'You can create between 1 and 50 vouchers at a time.');
    let expires = null;
    if (b.expiresDays != null && b.expiresDays !== '') {
      const exp = Number(b.expiresDays);
      if (!Number.isFinite(exp) || exp < 0 || exp > 3650) fail(400, 'Expiry days must be between 0 and 3650.');
      if (exp > 0) expires = Date.now() + exp * DAY;
    }
    const note = String(b.note || '').slice(0, 200), now = Date.now(), codes = [];
    for (let i = 0; i < count; i++) {
      for (let tries = 0; ; tries++) {
        const code = newVoucherCode();
        try { q('INSERT INTO vouchers(code,plan_id,days,created_by,expires,created,note) VALUES(?,?,?,?,?,?,?)').run(code, plan.id, days, me.id, expires, now, note); codes.push(code); break; }
        catch (e) { if (tries >= 5) throw e; }
      }
    }
    send(res, { ok: true, codes });
  },
  'POST /api/admin/payment': async (req, res) => {
    const b = await body(req, 5000), p = q("SELECT * FROM payments WHERE id=? AND status='pending'").get(Number(b.id) || 0) || fail(404, 'Payment not found or already handled.');
    if (b.approve) {
      activate(p.user_id, p.plan_id, 30);
      const buyer = q('SELECT id,referred_by FROM users WHERE id=?').get(p.user_id);
      const referrer = buyer?.referred_by ? q('SELECT id,reseller,commission FROM users WHERE id=?').get(buyer.referred_by) : null;
      if (referrer && referrer.reseller && referrer.id !== buyer.id && referrer.commission > 0 && !q('SELECT 1 FROM commissions WHERE payment_id=?').get(p.id)) {
        const amount = Math.round(p.amount * referrer.commission) / 100;
        if (amount > 0) q('INSERT INTO commissions(reseller_id,payment_id,buyer_id,amount,rate,created) VALUES(?,?,?,?,?,?)').run(referrer.id, p.id, buyer.id, amount, referrer.commission, Date.now());
      }
    }
    q('UPDATE payments SET status=? WHERE id=?').run(b.approve ? 'approved' : 'rejected', p.id);
    send(res, { ok: true });
  },
  'POST /api/admin/plan': async (req, res) => {
    const b = await body(req, 5000), num = (v, n) => { v = Number(v); if (!Number.isFinite(v) || v < 0 || v > 1e9) fail(400, `${n} must be a positive number.`); return v; };
    const id = Number(b.id) || 0, cur = q('SELECT * FROM plans WHERE id=?').get(id) || fail(404, 'Plan not found.');
    const modes = (Array.isArray(b.modes) ? b.modes : []).filter(m => Object.hasOwn(MODES, m)); if (!modes.length) fail(400, 'Choose at least one model.');
    const api = 'api' in b ? (b.api ? 1 : 0) : cur.api;
    q('UPDATE plans SET name=?,price=?,budget=?,modes=?,web=?,images=?,api=?,description=? WHERE id=?')
      .run(str(b.name, 40, 'Name'), id === 1 ? 0 : num(b.price, 'Price'), Math.round(num(b.budget, 'AI budget') * 1e6), modes.join(','), b.web ? 1 : 0, b.images ? 1 : 0, api, String(b.description || '').slice(0, 200), id);
    send(res, { ok: true });
  },
  'POST /api/admin/settings': async (req, res) => {
    const b = await body(req, 200_000);
    if (b.accent && !/^#[0-9a-f]{6}$/i.test(b.accent)) fail(400, 'Choose a valid colour.');
    if ('brand' in b) str(b.brand, 40, 'Brand name');
    const updates = {};
    for (const k of SETTINGS) if (typeof b[k] === 'string') updates[k] = b[k];
    for (const k of ['reseller_apply_open', 'api_open']) if (k in b && !['0', '1'].includes(b[k])) fail(400, 'Invalid setting value.');
    if ('reseller_commission' in b) { const v = Number(b.reseller_commission); if (!Number.isFinite(v) || v < 0 || v > 100) fail(400, 'Reseller commission must be between 0 and 100.'); updates.reseller_commission = String(v); }
    if ('reseller_payout_min' in b) { const v = Number(b.reseller_payout_min); if (!Number.isFinite(v) || v < 0 || v > 1e9) fail(400, 'Minimum payout must be a positive number.'); updates.reseller_payout_min = String(v); }
    for (const [k, v] of Object.entries(updates)) q('UPDATE settings SET value=? WHERE key=?').run(v.slice(0, 50_000), k);
    send(res, { ok: true });
  },
  'GET /api/admin/export': (req, res, me, m, url) => {
    const type = url.searchParams.get('type');
    if (type === 'users') {
      const rows = q('SELECT id,email,name,role,plan_id,plan_expires,reseller,commission,ref_code,referred_by,suspended,created FROM users ORDER BY id').all();
      return csv(res, 'customers.csv', ['id', 'email', 'name', 'role', 'plan_id', 'plan_expires', 'reseller', 'commission', 'ref_code', 'referred_by', 'suspended', 'created'],
        rows.map(x => [x.id, x.email, x.name, x.role, x.plan_id, x.plan_expires ? new Date(x.plan_expires).toISOString() : '', x.reseller, x.commission, x.ref_code, x.referred_by ?? '', x.suspended, new Date(x.created).toISOString()]));
    }
    if (type === 'payments') {
      const rows = q('SELECT p.id,p.created,p.email,p.amount,p.currency,p.reference,p.status,pl.name plan FROM payments p JOIN plans pl ON pl.id=p.plan_id ORDER BY p.id').all();
      return csv(res, 'payments.csv', ['id', 'created', 'email', 'plan', 'amount', 'currency', 'reference', 'status'],
        rows.map(p => [p.id, new Date(p.created).toISOString(), p.email, p.plan, p.amount, p.currency, p.reference, p.status]));
    }
    if (type === 'usage') {
      const since = Date.now() - PERIOD;
      const rows = q('SELECT us.created, u.email, us.model, us.input, us.output, us.cost, us.source FROM usage us LEFT JOIN users u ON u.id=us.user_id WHERE us.created>? ORDER BY us.id').all(since);
      return csv(res, 'usage.csv', ['created', 'email', 'model', 'input_tokens', 'output_tokens', 'cost_usd', 'source'],
        rows.map(x => [new Date(x.created).toISOString(), x.email || '', x.model, x.input, x.output, (x.cost / 1e6).toFixed(6), x.source]));
    }
    if (type === 'commissions') {
      const rows = q(`SELECT c.id,c.created,c.amount,c.rate,pl.name plan,p.reference,r.email reseller,b.email buyer
        FROM commissions c JOIN users r ON r.id=c.reseller_id LEFT JOIN users b ON b.id=c.buyer_id LEFT JOIN payments p ON p.id=c.payment_id LEFT JOIN plans pl ON pl.id=p.plan_id ORDER BY c.id`).all();
      return csv(res, 'commissions.csv', ['id', 'created', 'reseller', 'buyer', 'plan', 'reference', 'rate_percent', 'amount'],
        rows.map(c => [c.id, new Date(c.created).toISOString(), c.reseller, c.buyer || '', c.plan || '', c.reference || '', c.rate, c.amount]));
    }
    if (type === 'payouts') {
      const rows = q('SELECT p.id,p.created,p.amount,p.method,p.details,p.status,p.note,p.handled,u.email FROM payouts p JOIN users u ON u.id=p.user_id ORDER BY p.id').all();
      return csv(res, 'payouts.csv', ['id', 'created', 'reseller', 'amount', 'method', 'details', 'status', 'note', 'handled'],
        rows.map(p => [p.id, new Date(p.created).toISOString(), p.email, p.amount, p.method, p.details, p.status, p.note, p.handled ? new Date(p.handled).toISOString() : '']));
    }
    fail(400, 'Unknown export type.');
  }
};
const ownChat = (u, id) => q('SELECT * FROM chats WHERE id=? AND user_id=?').get(id, u.id) || fail(404, 'Chat not found.');
async function chatRoute(req, res, u, id) {
  const c = ownChat(u, id);
  if (req.method === 'GET') return send(res, { ...c, generating: running.get(u.id)?.chatId === id, messages: q('SELECT id,role,content,reasoning,images,files,sources,note FROM messages WHERE chat_id=? ORDER BY id').all(id)
    .map(m => ({ ...m, images: parse(m.images), files: (parse(m.files) || []).map(f => f.name), sources: parse(m.sources) })) });
  if (req.method === 'PATCH') { const b = await body(req, 2000); q('UPDATE chats SET title=? WHERE id=?').run(str(b.title, 80, 'Title'), id); return send(res, { ok: true }); }
  if (req.method === 'DELETE') { if (running.get(u.id)?.chatId === id) running.get(u.id).ctrl.abort(); q('DELETE FROM chats WHERE id=?').run(id); return send(res, { ok: true }); }
  fail(405, 'Not allowed.');
}

const STATIC = { '/': 'index.html', '/admin': 'admin.html', '/terms': 'legal.html', '/privacy': 'legal.html', '/reseller': 'reseller.html', '/app.js': 'app.js', '/admin.js': 'admin.js', '/legal.js': 'legal.js', '/common.js': 'common.js', '/reseller.js': 'reseller.js', '/style.css': 'style.css', '/favicon.svg': 'favicon.svg', '/fonts/space-grotesk.woff2': 'fonts/space-grotesk.woff2', '/fonts/jetbrains-mono.woff2': 'fonts/jetbrains-mono.woff2' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const allowedOrigin = new URL(PUBLIC_URL).origin;

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
  if (SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    const url = new URL(req.url, 'http://x'), key = `${req.method} ${url.pathname}`;
    if (url.pathname.startsWith('/api/v1/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    }
    if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
      const f = STATIC[url.pathname], data = await readFile(path.join(ROOT, 'public', f));
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)], 'Cache-Control': 'no-cache' }); return res.end(data);
    }
    if (!url.pathname.startsWith('/api/')) fail(404, 'Not found.');
    const origin = req.headers.origin;
    if (req.method !== 'GET' && !url.pathname.startsWith('/api/v1/') && origin && origin !== allowedOrigin && origin !== `http://${HOST}:${PORT}`) fail(403, 'Request blocked. Check PUBLIC_URL in the .env file.');
    if (Object.hasOwn(routes, key)) return await routes[key](req, res);
    const u = userOf(req) || fail(401, 'Please log in.');
    if (Object.hasOwn(userRoutes, key)) return await userRoutes[key](req, res, u, null, url);
    const m = /^\/api\/chats\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (m) return await chatRoute(req, res, u, m[1]);
    if (Object.hasOwn(adminRoutes, key)) { if (u.role !== 'admin') fail(403, 'Admins only.'); return await adminRoutes[key](req, res, u, null, url); }
    fail(404, 'Not found.');
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (res.headersSent) return res.end();
    send(res, { error: e instanceof HttpError ? e.message : 'Something went wrong. Please try again.' }, e.status || 500);
  }
});
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other program or change PORT in .env.` : e); process.exit(1); });
server.listen(PORT, HOST, () => {
  console.log(`Running at ${PUBLIC_URL}`);
  if (!providerSettings('deepseek').key) console.log('DeepSeek answers are offline: save the DeepSeek provider key in the admin Providers view or set DEEPSEEK_API_KEY.');
  if (!providerSettings('bf16').key) console.log('Uncensored answers are offline: save the bf16.ai provider key in the admin Providers view or set BF16_API_KEY.');
});
