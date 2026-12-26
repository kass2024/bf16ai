import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

function newRefCode(db) {
  for (;;) {
    const code = randomBytes(4).toString('hex');
    if (!db.prepare('SELECT 1 FROM users WHERE ref_code=?').get(code)) return code;
  }
}

export function openDb(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
  PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS plans(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL, budget INTEGER NOT NULL,
    modes TEXT NOT NULL, web INTEGER NOT NULL, images INTEGER NOT NULL, api INTEGER NOT NULL DEFAULT 1,
    description TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS users(
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user', plan_id INTEGER NOT NULL DEFAULT 1 REFERENCES plans(id),
    plan_expires INTEGER, period_start INTEGER NOT NULL, suspended INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
    ref_code TEXT, referred_by INTEGER, reseller INTEGER NOT NULL DEFAULT 0, commission REAL NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, updated INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS chats_user ON chats(user_id, updated);
  CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role TEXT NOT NULL, content TEXT NOT NULL, reasoning TEXT, images TEXT, files TEXT, sources TEXT, tools TEXT, note TEXT, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
  CREATE TABLE IF NOT EXISTS usage(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    model TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cost INTEGER NOT NULL, created INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'web');
  CREATE INDEX IF NOT EXISTS usage_user ON usage(user_id, created);
  CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    email TEXT NOT NULL, plan_id INTEGER NOT NULL REFERENCES plans(id), amount REAL NOT NULL, currency TEXT NOT NULL,
    reference TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS reseller_applications(
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS commissions(
    id INTEGER PRIMARY KEY, reseller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
    buyer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    amount REAL NOT NULL, rate REAL NOT NULL, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS commissions_reseller ON commissions(reseller_id, created);
  CREATE TABLE IF NOT EXISTS payouts(
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount REAL NOT NULL, method TEXT NOT NULL, details TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, handled INTEGER);
  CREATE TABLE IF NOT EXISTS vouchers(
    id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, plan_id INTEGER NOT NULL REFERENCES plans(id),
    days INTEGER NOT NULL, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    redeemed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    expires INTEGER, revoked INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, redeemed INTEGER,
    note TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS api_keys(
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, prefix TEXT NOT NULL, hash TEXT UNIQUE NOT NULL,
    created INTEGER NOT NULL, last_used INTEGER);
  `);
  const cols = t => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
  const addCol = (t, name, def) => { if (!cols(t).has(name)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${name} ${def}`); };
  addCol('plans', 'api', 'INTEGER NOT NULL DEFAULT 1');
  addCol('users', 'ref_code', 'TEXT');
  addCol('users', 'referred_by', 'INTEGER');
  addCol('users', 'reseller', 'INTEGER NOT NULL DEFAULT 0');
  addCol('users', 'commission', 'REAL NOT NULL DEFAULT 0');
  addCol('usage', 'source', "TEXT NOT NULL DEFAULT 'web'");
  for (const u of db.prepare('SELECT id FROM users WHERE ref_code IS NULL').all()) {
    db.prepare('UPDATE users SET ref_code=? WHERE id=?').run(newRefCode(db), u.id);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_ref_code ON users(ref_code)');
  if (!db.prepare('SELECT 1 FROM plans').get()) {
    // budget = maximum DeepSeek cost per 30 days, in millionths of a dollar
    const p = db.prepare('INSERT INTO plans(id,name,price,budget,modes,web,images,api,description) VALUES(?,?,?,?,?,?,?,?,?)');
    p.run(1, 'Free', 0, 50_000, 'fast', 0, 1, 1, 'Try it out with everyday questions');
    p.run(2, 'Plus', 10, 3_000_000, 'fast,think,uncensored', 1, 1, 1, 'Deeper thinking, uncensored models and web search');
    p.run(3, 'Pro', 25, 10_000_000, 'fast,think,pro,uncensored', 1, 1, 1, 'The strongest models and the highest limits');
  }
  const defaults = {
    brand: 'Bf16Tech Chat', tagline: 'Ask, write, plan and code with an AI assistant that keeps up.', accent: '#fe7da8', currency: 'USD',
    contact: 'info@bf16.tech', signup_open: '1',
    reseller_apply_open: '1', reseller_commission: '20', reseller_payout_min: '20', api_open: '1',
    payment_instructions: 'Payments are not set up yet. Please contact info@bf16.tech for help.',
    system_prompt: 'You are {brand}, a helpful, honest and friendly AI assistant. Reply in the language the user writes in. Use Markdown when it makes the answer clearer, and always put code in fenced code blocks. Write maths in plain text, not LaTeX. If you are unsure, say so. If asked, say that you are an AI service that runs on third-party language models; never claim to be ChatGPT or Claude. Today is {date}.',
    terms: `DRAFT: have this checked by a lawyer before you sell.\n\n1. The service. {brand} gives you access to an AI assistant. Answers are generated by AI, may contain errors and are for reference only. Do not rely on them as medical, legal or financial advice.\n\n2. Your account. Keep your password private. You are responsible for activity on your account.\n\n3. Acceptable use. Do not use the service for anything illegal, to harm others, to infringe rights, or to attack or overload the service. We may suspend accounts that do.\n\n4. Plans. Paid plans last 30 days from activation and include a usage allowance. They do not renew automatically.\n\n5. Liability. The service is provided as is, to the extent the law allows.\n\nContact: {contact}`,
    privacy: `DRAFT: have this checked by a lawyer before you sell.\n\nWhat we store: your name, email, a protected form of your password, your chats, uploaded images and files, your usage and your payment references.\n\nWhy: to run your account, show your chat history and apply plan limits.\n\nWho receives it: your messages, images and files are sent to our AI model providers, DeepSeek and bf16.ai, to produce answers. They may process them outside your country. Do not enter information you do not want processed this way.\n\nYour choices: you can delete any chat, or your whole account, in Settings.\n\nContact: {contact}`
  };
  const s = db.prepare('INSERT OR IGNORE INTO settings VALUES(?,?)');
  for (const [k, v] of Object.entries(defaults)) s.run(k, v);
  return db;
}
