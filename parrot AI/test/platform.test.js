import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock, seen } from './mock-deepseek.js';
const B = 'http://127.0.0.1:3977', dir = mkdtempSync(path.join(tmpdir(), 'aip-')); let up, srv;
before(async () => {
  up = await mock(3978);
  srv = spawn(process.execPath, [path.join(import.meta.dirname, '../server.js')], { env: { ...process.env, PORT: '3977', HOST: '127.0.0.1', PUBLIC_URL: B, TRUST_PROXY: '0', DEEPSEEK_API_KEY: 'test', DEEPSEEK_BASE_URL: 'http://127.0.0.1:3978', BF16_API_KEY: 'test', BF16_BASE_URL: 'http://127.0.0.1:3978', CONFIG_ENCRYPTION_KEY: 'a'.repeat(64), DB_FILE: path.join(dir, 't.db') }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(r => srv.stdout.once('data', r));
});
after(async () => { srv.kill(); await new Promise(r => srv.once('exit', r)); up.close(); up.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });
function client() {
  let sid = '';
  return async (p, data, method, headers = {}) => {
    const r = await fetch(B + p, { method: method || (data ? 'POST' : 'GET'), headers: { cookie: sid, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: data && JSON.stringify(data) });
    const c = r.headers.get('set-cookie'); if (c) sid = c.split(';')[0];
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t.trim().split('\n').map(l => JSON.parse(l)); }
    if (p === '/api/chat' && r.ok) j = t.trim().split('\n').map(l => JSON.parse(l));
    return { s: r.status, j };
  };
}
const admin = client(), ann = client(), bob = client();
const join = (c, name) => c('/api/signup', { name, email: `${name}@example.com`, password: 'password-1', accept: true });

test('accounts: first is admin, others are not', async () => {
  assert.equal((await admin('/api/me')).s, 401);
  for (const [c, n] of [[admin, 'boss'], [ann, 'ann'], [bob, 'bob']]) assert.equal((await join(c, n)).s, 200);
  assert.equal((await admin('/api/me')).j.admin, true); assert.equal((await ann('/api/me')).j.admin, false);
  assert.equal((await join(client(), 'ann')).s, 409);
  assert.equal((await client()('/api/login', { email: 'ann@example.com', password: 'wrong-pass' })).s, 401);
  for (const p of ['/api/admin/overview', '/api/admin/users']) assert.equal((await ann(p)).s, 403);
  assert.equal((await ann('/api/admin/user', { id: 2, action: 'plan', planId: 3, days: 30 })).s, 403);
});
test('requests from other websites are blocked', async () => assert.equal((await ann('/api/stop', {}, 'POST', { origin: 'https://evil.example' })).s, 403));
let chatId;
test('chat streams, saves, and counts cost', async () => {
  const r = await ann('/api/chat', { mode: 'fast', content: 'Hello' }); assert.equal(r.s, 200);
  chatId = r.j[0].chatId; assert.equal(r.j.at(-1).title, 'A test title');
  const c = (await ann('/api/chats/' + chatId)).j; assert.equal(c.messages.length, 2); assert.match(c.messages[1].content, /Done/);
  const u = (await admin('/api/admin/users?q=ann')).j[0]; // answer + title, each 200*.006 + 800*.3 + 500*1.2 = 841.2 -> 842
  assert.equal(Math.round(u.used * 1e6), 1684);
});
test('uncensored mode uses the bf16.ai provider contract', async () => {
  const r = await admin('/api/chat', { mode: 'uncensored', content: 'Hello uncensored' });
  assert.equal(r.s, 200);
  const sent = seen.find(x => x.model === 'deepseek/deepseek-v4.1-flash-uncensored');
  assert.ok(sent);
  assert.equal(sent.reasoning_effort, 'off');
  assert.equal(sent.thinking, undefined);
  assert.ok(sent.user);
  assert.ok(r.j.some(e => e.type === 'done' && e.id));
  const ov = (await admin('/api/admin/overview')).j;
  assert.equal(ov.keys.deepseek, true); assert.equal(ov.keys.bf16, true); assert.equal(ov.keySet, true);
});
test('admin provider keys are encrypted, editable and balance-checked', async () => {
  const prov = (await admin('/api/admin/providers')).j;
  assert.equal(prov.deepseek.has_key, true); assert.equal(prov.deepseek.source, 'database');
  assert.equal(prov.deepseek.api_key, 'test'); assert.equal(prov.bf16.has_key, true); assert.equal(prov.bf16.source, 'database');
  assert.equal(prov.deepseek.balance.ok, true); assert.equal(prov.deepseek.balance.balances[0].currency, 'USD');
  assert.equal(prov.bf16.balance.ok, true); assert.equal(Number(prov.bf16.balance.available_usd), 15.5);
  assert.deepEqual(prov.routes.map(r => r.mode), ['fast', 'think', 'pro', 'uncensored']);
  const db = new DatabaseSync(path.join(dir, 't.db'), { readOnly: true });
  const row = db.prepare("SELECT value FROM settings WHERE key='provider_deepseek_key'").get();
  db.close();
  assert.ok(row.value.startsWith('v1:')); assert.notEqual(row.value, 'test');
  const saved = await admin('/api/admin/providers/deepseek', { api_key: 'sk-new-deepseek-key-1234567890' });
  assert.equal(saved.s, 200); assert.equal(saved.j.deepseek.api_key, 'sk-new-deepseek-key-1234567890'); assert.equal(saved.j.deepseek.source, 'database');
  const savedBf = await admin('/api/admin/providers/bf16', { api_key: 'sk-new-bf16-key-1234567890', include_cost: false });
  assert.equal(savedBf.s, 200); assert.equal(savedBf.j.bf16.api_key, 'sk-new-bf16-key-1234567890'); assert.equal(savedBf.j.bf16.include_cost, false);
  assert.equal((await admin('/api/admin/providers/deepseek', { base_url: 'http://insecure.example', api_key: 'sk-new-deepseek-key-1234567890' })).s, 400);
  assert.equal((await admin('/api/admin/providers/bf16', { base_url: 'https://evil.example/v1', api_key: 'sk-new-bf16-key-1234567890', include_cost: true })).s, 400);
  const dsBal = await admin('/api/admin/providers/deepseek/balance', {});
  assert.equal(dsBal.s, 200); assert.equal(dsBal.j.balance.ok, true);
  const bfBal = await admin('/api/admin/providers/bf16/balance', {});
  assert.equal(bfBal.s, 200); assert.equal(bfBal.j.balance.ok, true);
});
test('customers cannot open each other\'s chats', async () => {
  assert.equal((await bob('/api/chats/' + chatId)).s, 404); assert.equal((await bob('/api/chats/' + chatId, {}, 'DELETE')).s, 404);
  assert.equal((await bob('/api/chat', { mode: 'fast', content: 'x', chatId })).s, 404);
});
test('follow-up, retry and edit', async () => {
  await ann('/api/chat', { mode: 'fast', content: 'Second', chatId }); assert.deepEqual(seen.at(-1).messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
  await ann('/api/chat', { mode: 'fast', regenerate: true, chatId }); let m = (await ann('/api/chats/' + chatId)).j.messages; assert.equal(m.length, 4);
  await ann('/api/chat', { mode: 'fast', editId: m[0].id, content: 'Changed', chatId }); m = (await ann('/api/chats/' + chatId)).j.messages; assert.equal(m.length, 2); assert.equal(m[0].content, 'Changed');
});
test('plan limits and the payment flow', async () => {
  assert.equal((await ann('/api/chat', { mode: 'think', content: 'x' })).s, 402); assert.equal((await ann('/api/chat', { mode: 'fast', web: true, content: 'x' })).s, 402);
  assert.equal((await ann('/api/payments', { planId: 2, reference: 'TX1' })).s, 200); assert.equal((await ann('/api/payments', { planId: 2, reference: 'TX1' })).s, 409);
  const p = (await admin('/api/admin/overview')).j.payments[0];
  assert.equal((await ann('/api/admin/payment', { id: p.id, approve: true })).s, 403);
  assert.equal((await admin('/api/admin/payment', { id: p.id, approve: true })).s, 200); assert.equal((await admin('/api/admin/payment', { id: p.id, approve: true })).s, 404);
  assert.equal((await ann('/api/me')).j.plan.name, 'Plus');
  const r = await ann('/api/chat', { mode: 'think', web: true, content: 'news' }); assert.ok(r.j.some(e => e.type === 'think')); assert.ok(r.j.some(e => e.text === 'Searching: news'));
  assert.deepEqual(r.j.find(e => e.type === 'done').sources, [{ url: 'https://example.com/a', title: 'Example' }]);
  await ann('/api/chat', { mode: 'think', web: true, content: 'more', chatId: r.j[0].chatId }); const a = seen.at(-1).messages[2]; assert.ok(a.reasoning_content && a.server_tool_calls);
});
test('stop, one answer at a time, provider failure', async () => {
  const slow = ann('/api/chat', { mode: 'fast', content: 'SLOW' }); await new Promise(r => setTimeout(r, 300));
  assert.equal((await ann('/api/chat', { mode: 'fast', content: 'x' })).s, 409); await ann('/api/stop', {});
  const d = (await slow).j.find(e => e.type === 'done'); assert.equal(d.note, 'Stopped.'); assert.ok(d.id);
  const f = (await ann('/api/chat', { mode: 'fast', content: 'FAIL' })).j; assert.ok(f.some(e => e.type === 'error' && !/balance/i.test(e.text)));
  assert.match((await admin('/api/admin/overview')).j.lastError.text, /402/);
});
test('used-up allowance and suspension block chat', async () => {
  await admin('/api/admin/plan', { id: 1, name: 'Free', price: 0, budget: 0.0001, modes: ['fast'], images: true });
  assert.equal((await bob('/api/chat', { mode: 'fast', content: 'x' })).s, 402);
  const id = (await admin('/api/admin/users?q=bob')).j[0].id; await admin('/api/admin/user', { id, action: 'suspend', value: true }); assert.equal((await bob('/api/me')).s, 401);
});
test('delete account removes data', async () => { assert.equal((await ann('/api/delete-account', { password: 'password-1' })).s, 200); assert.equal((await ann('/api/me')).s, 401); assert.equal((await admin('/api/admin/users?q=ann')).j.length, 0); });
