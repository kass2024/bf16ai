import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from './mock-deepseek.js';

const B = 'http://127.0.0.1:3979', dir = mkdtempSync(path.join(tmpdir(), 'aips-')); let up, srv;
before(async () => {
  up = await mock(3980);
  srv = spawn(process.execPath, [path.join(import.meta.dirname, '../server.js')], { env: { ...process.env, PORT: '3979', HOST: '127.0.0.1', PUBLIC_URL: B, TRUST_PROXY: '0', DEEPSEEK_API_KEY: 'test', DEEPSEEK_BASE_URL: 'http://127.0.0.1:3980', DB_FILE: path.join(dir, 's.db') }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(r => srv.stdout.once('data', r));
});
after(async () => { srv.kill(); await new Promise(r => srv.once('exit', r)); up.close(); up.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });
function client() {
  let sid = '';
  const call = async (p, data, method, headers = {}) => {
    const r = await fetch(B + p, { method: method || (data ? 'POST' : 'GET'), headers: { cookie: sid, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: data && JSON.stringify(data) });
    const c = r.headers.get('set-cookie'); if (c) sid = c.split(';')[0];
    const t = await r.text();
    if (/^text\/csv/.test(r.headers.get('content-type') || '')) return { s: r.status, text: t };
    let j; try { j = JSON.parse(t); } catch { j = t.trim().split('\n').map(l => JSON.parse(l)); }
    return { s: r.status, j };
  };
  return call;
}
const admin = client(), reseller = client(), buyer = client(), free = client();
const join = (c, name, extra = {}) => c('/api/signup', { name, email: `${name}@example.com`, password: 'password-1', accept: true, ...extra });

test('reseller program: application, referral, commission and payout', async () => {
  for (const [c, n] of [[admin, 'boss'], [reseller, 'rita'], [buyer, 'ben'], [free, 'fay']]) assert.equal((await join(c, n)).s, 200);
  assert.equal((await reseller('/api/reseller')).j.reseller, false);
  assert.equal((await reseller('/api/reseller/apply', { message: 'I have an audience' })).s, 200);
  assert.equal((await reseller('/api/reseller/apply', { message: 'again' })).s, 409);
  const list = (await admin('/api/admin/resellers')).j;
  assert.equal(list.applications.filter(a => a.status === 'pending').length, 1);
  assert.equal((await reseller('/api/admin/reseller', { action: 'approve', id: list.applications[0].id, commission: 20 })).s, 403);
  const app = list.applications.find(a => a.status === 'pending');
  assert.equal((await admin('/api/admin/reseller', { action: 'approve', id: app.id, commission: 20 })).s, 200);
  const rd = (await reseller('/api/reseller')).j;
  assert.equal(rd.reseller, true); assert.equal(rd.commission, 20); assert.ok(rd.code);
  const invited = client();
  assert.equal((await join(invited, 'ivy', { ref: rd.code })).s, 200);
  const r2 = (await reseller('/api/reseller')).j;
  assert.equal(r2.stats.referrals, 1); assert.equal(r2.referrals[0].plan, 'Free'); assert.match(r2.referrals[0].email, /\*\*\*@example\.com$/);
  assert.equal((await invited('/api/payments', { planId: 2, reference: 'REF-1' })).s, 200);
  const pay = (await admin('/api/admin/overview')).j.payments.find(p => p.reference === 'REF-1');
  assert.equal((await admin('/api/admin/payment', { id: pay.id, approve: true })).s, 200);
  const r3 = (await reseller('/api/reseller')).j;
  assert.equal(r3.stats.earned, 2); assert.equal(r3.stats.available, 2); assert.equal(r3.stats.paying, 1);
  assert.equal((await admin('/api/admin/settings', { reseller_payout_min: '1' })).s, 200);
  assert.equal((await reseller('/api/reseller/payout', { amount: 5, method: 'Bank', details: '123' })).s, 400);
  assert.equal((await reseller('/api/reseller/payout', { amount: 0.5, method: 'Bank', details: '123' })).s, 400);
  assert.equal((await reseller('/api/reseller/payout', { amount: 2, method: 'Bank', details: '123' })).s, 200);
  assert.equal((await reseller('/api/reseller/payout', { amount: 1, method: 'Bank', details: '123' })).s, 409);
  let r4 = (await reseller('/api/reseller')).j;
  assert.equal(r4.stats.available, 0); assert.equal(r4.payouts[0].status, 'pending');
  const pr = (await admin('/api/admin/resellers')).j.payouts.find(p => p.status === 'pending');
  assert.ok(pr);
  assert.equal((await admin('/api/admin/reseller', { action: 'payout', id: pr.id, approve: false })).s, 200);
  r4 = (await reseller('/api/reseller')).j;
  assert.equal(r4.stats.available, 2); assert.equal(r4.payouts[0].status, 'rejected');
  assert.equal((await reseller('/api/reseller/payout', { amount: 2, method: 'Bank', details: '123' })).s, 200);
  const pr2 = (await admin('/api/admin/resellers')).j.payouts.find(p => p.status === 'pending');
  assert.equal((await admin('/api/admin/reseller', { action: 'payout', id: pr2.id, approve: true })).s, 200);
  r4 = (await reseller('/api/reseller')).j;
  assert.equal(r4.stats.paid, 2); assert.equal(r4.stats.pending, 0); assert.equal(r4.stats.available, 0);
  assert.equal((await admin('/api/admin/reseller', { action: 'payout', id: pr2.id, approve: true })).s, 404);
  const ben = (await admin('/api/admin/users?q=ben')).j[0];
  assert.equal((await admin('/api/admin/user', { id: ben.id, action: 'reseller', value: true, commission: 15 })).s, 200);
  assert.equal((await buyer('/api/reseller')).j.reseller, true);
  assert.equal((await admin('/api/admin/user', { id: ben.id, action: 'reseller', value: false })).s, 200);
  assert.equal((await buyer('/api/reseller')).j.reseller, false);
});

test('vouchers: bulk create, redeem and revoke', async () => {
  assert.equal((await free('/api/admin/vouchers', {})).s, 403);
  const cr = await admin('/api/admin/vouchers', { planId: 2, days: 30, count: 2, expiresDays: 30, note: 'promo' });
  assert.equal(cr.s, 200); assert.equal(cr.j.codes.length, 2);
  const [c1, c2] = cr.j.codes;
  const norm = c1.replaceAll('-', '').toLowerCase();
  const rr = await free('/api/vouchers/redeem', { code: norm });
  assert.equal(rr.s, 200); assert.equal(rr.j.plan, 'Plus'); assert.equal(rr.j.days, 30);
  assert.equal((await free('/api/me')).j.plan.name, 'Plus');
  assert.equal((await buyer('/api/vouchers/redeem', { code: c1 })).s, 409);
  const v2 = (await admin('/api/admin/vouchers')).j.vouchers.find(v => v.code === c2);
  assert.equal((await admin('/api/admin/vouchers', { action: 'revoke', id: v2.id })).s, 200);
  assert.equal((await buyer('/api/vouchers/redeem', { code: c2 })).s, 400);
  assert.equal((await free('/api/vouchers/redeem', { code: 'NOPE' })).s, 400);
});

test('API keys and OpenAI-compatible endpoint', async () => {
  const created = await buyer('/api/keys', { name: 'My app' });
  assert.equal(created.s, 200); assert.match(created.j.key, /^sk-[a-f0-9]{48}$/);
  const key = created.j.key, list = (await buyer('/api/keys')).j;
  assert.equal(list.length, 1); assert.ok(!JSON.stringify(list).includes(key)); assert.equal(list[0].prefix, key.slice(0, 11));
  const call = (k, body) => fetch(B + '/api/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const models = await fetch(B + '/api/v1/models', { headers: { Authorization: 'Bearer ' + key } });
  assert.equal(models.status, 200); assert.deepEqual((await models.json()).data.map(m => m.id), ['fast', 'think', 'pro', 'uncensored']);
  let r = await call(key, { model: 'fast', messages: [{ role: 'user', content: 'Hello API' }] });
  assert.equal(r.status, 200); const j = await r.json();
  assert.equal(j.object, 'chat.completion'); assert.equal(j.choices[0].message.role, 'assistant'); assert.ok(j.choices[0].message.content);
  const pre = await fetch(B + '/api/v1/chat/completions', { method: 'OPTIONS', headers: { Origin: 'https://app.example' } });
  assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  r = await fetch(B + '/api/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Origin: 'https://app.example' }, body: JSON.stringify({ model: 'fast', messages: [{ role: 'user', content: 'From a browser app' }] }) });
  assert.equal(r.status, 200);
  assert.equal((await call(key, { model: 'think', messages: [{ role: 'user', content: 'x' }] })).status, 402);
  const fk = (await free('/api/keys', { name: 'Streamer' })).j.key;
  r = await call(fk, { model: 'think', stream: true, messages: [{ role: 'user', content: 'Hi stream' }] });
  assert.equal(r.status, 200); const text = await r.text();
  assert.match(text, /"object":"chat.completion.chunk"/); assert.match(text, /data: \[DONE\]/); assert.ok(text.includes('Here is'));
  assert.equal((await call('sk-bad', { model: 'fast', messages: [{ role: 'user', content: 'x' }] })).status, 401);
  const kid = (await buyer('/api/keys')).j[0].id;
  assert.equal((await buyer('/api/keys/revoke', { id: kid })).s, 200);
  assert.equal((await fetch(B + '/api/v1/models', { headers: { Authorization: 'Bearer ' + key } })).status, 401);
});

test('billing history, usage and CSV exports', async () => {
  assert.deepEqual((await reseller('/api/me/payments')).j, []);
  const usage = (await buyer('/api/me/usage')).j;
  assert.ok(usage.requests >= 1); assert.ok(usage.models.some(m => m.model === 'deepseek-flash')); assert.equal(usage.cost, undefined);
  const exp = await admin('/api/admin/export?type=payments');
  assert.equal(exp.s, 200); assert.match(exp.text, /REF-1/); assert.match(exp.text, /approved/);
  assert.match((await admin('/api/admin/export?type=users')).text, /rita@example\.com/);
  assert.match((await admin('/api/admin/export?type=usage')).text, /api/);
  assert.match((await admin('/api/admin/export?type=commissions')).text, /rita@example\.com/);
  assert.match((await admin('/api/admin/export?type=payouts')).text, /Bank/);
  assert.equal((await buyer('/api/admin/export?type=users')).s, 403);
  const ov = (await admin('/api/admin/overview')).j;
  assert.ok(ov.resellers >= 1); assert.equal(ov.revenueAll, 10); assert.ok(ov.apiRequests >= 2);
});
