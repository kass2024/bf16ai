import { $, el, api, toast, field, form, date, money, applyBrand } from '/common.js';
const root = $('#root');
let cfg, data;

const copyBtn = text => el('button', { onclick: async e => { try { await navigator.clipboard.writeText(text); const o = e.target.textContent; e.target.textContent = 'Copied'; setTimeout(() => e.target.textContent = o, 1500); } catch { toast('Copying is blocked by your browser.', true); } } }, 'Copy');
const table = (head, rows, none) => rows.length ? el('div', { class: 'table' }, el('table', {}, el('thead', {}, el('tr', {}, head.map(h => el('th', {}, h)))), el('tbody', {}, rows.map(r => el('tr', {}, r.map(c => el('td', {}, c))))))) : el('p', { class: 'muted' }, none);

async function load() {
  data = await api('/api/reseller');
  draw();
}
function draw() {
  const cur = cfg.currency;
  const head = el('header', {}, el('h1', {}, 'Reseller'), el('a', { href: '/' }, 'Back to chat'));
  if (!data.reseller) {
    const c = data.config, app = data.application;
    const parts = [
      el('h2', {}, 'Partner and resell'),
      el('p', {}, `Recommend ${cfg.brand} to your audience and earn ${c.commission}% commission on every paid plan they buy. Payouts are sent manually once approved, with a minimum of ${money(c.payoutMin, cur)}.`),
      app?.status === 'pending' && el('p', { class: 'note' }, 'Your application is waiting for review.'),
      app?.status === 'rejected' && el('p', { class: 'note' }, 'Your last application was not approved. You can apply again below.')
    ];
    if (!c.open) parts.push(el('p', { class: 'muted' }, 'Reseller applications are closed at the moment.'));
    else if (app?.status === 'pending') parts.push(el('p', { class: 'muted' }, `Applied on ${date(app.created)}.`));
    else parts.push(form([field('Why do you want to resell? (optional)', el('textarea', { name: 'message', rows: 4, maxLength: 1000 }))], app?.status === 'rejected' ? 'Apply again' : 'Apply to become a reseller', async f => {
      await api('/api/reseller/apply', { message: f.message.value });
      toast('Application sent. An admin will review it.'); await load();
    }));
    root.replaceChildren(el('main', { class: 'admin' }, head, el('article', { class: 'card' }, ...parts.filter(Boolean))));
    return;
  }
  const s = data.stats, link = data.link;
  const stats = el('dl', { class: 'stats' }, [
    ['Referrals', s.referrals], ['Paying referrals', s.paying], ['Commission rate', `${data.commission}%`],
    ['Total earned', money(s.earned, cur)], ['Pending payout', money(s.pending, cur)], ['Available balance', money(s.available, cur)]
  ].map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, String(v)))));
  const linkBox = el('article', { class: 'card' },
    el('h2', {}, 'Your referral link'),
    el('p', { class: 'muted' }, 'Share this link. Anyone who creates an account through it is linked to you.'),
    el('div', { class: 'row' }, el('div', { class: 'plain pay grow' }, link), copyBtn(link)),
    el('p', { class: 'muted' }, `Referral code: ${data.code}`));
  const canRequest = s.available > 0 && s.available >= data.config.payoutMin && s.pending <= 0;
  const payoutForm = el('article', { class: 'card' },
    el('h2', {}, 'Request a payout'),
    el('p', { class: 'muted' }, `Available: ${money(s.available, cur)}. Minimum payout: ${money(data.config.payoutMin, cur)}.`),
    canRequest ? form([
      el('div', { class: 'grid' }, field('Amount', el('input', { name: 'amount', type: 'number', min: data.config.payoutMin, max: s.available, step: '0.01', value: String(s.available), required: true })),
        field('Payout method', el('input', { name: 'method', placeholder: 'Bank transfer, mobile money, PayPal…', maxLength: 60, required: true }))),
      field('Payout details', el('input', { name: 'details', placeholder: 'Account number, phone number or email', maxLength: 400, required: true }))
    ], 'Request payout', async f => {
      await api('/api/reseller/payout', { amount: Number(f.amount.value), method: f.method.value, details: f.details.value });
      toast('Payout requested. An admin will review it.'); await load();
    }) : el('p', { class: 'note' }, s.pending > 0 ? 'You already have a payout request waiting.' : `You need at least ${money(data.config.payoutMin, cur)} available to request a payout.`));
  root.replaceChildren(el('main', { class: 'admin' }, head, stats, linkBox, payoutForm,
    el('div', {}, el('h2', {}, 'Commissions'), table(['Date', 'Customer', 'Plan', 'Rate', 'Amount'],
      data.commissions.map(c => [date(c.created), el('span', {}, c.buyer || '—', el('br'), el('small', { class: 'muted' }, c.buyer_email)), c.plan || '—', `${c.rate}%`, money(c.amount, cur)]), 'No commissions yet. Share your link to get started.')),
    el('div', {}, el('h2', {}, 'Referred customers'), table(['Customer', 'Email', 'Joined', 'Plan'],
      data.referrals.map(r => [r.name, r.email, date(r.joined), r.plan]), 'No referrals yet.')),
    el('div', {}, el('h2', {}, 'Payout history'), table(['Date', 'Amount', 'Method', 'Status', 'Note'],
      data.payouts.map(p => [date(p.created), money(p.amount, cur), `${p.method} · ${p.details}`, p.status, p.note || '—']), 'No payout requests yet.'))));
}
async function start() {
  cfg = await api('/api/config'); applyBrand(cfg);
  try { await api('/api/me'); } catch (e) { if (e.status === 401) return location.href = '/'; throw e; }
  document.title = `Reseller · ${cfg.brand}`;
  await load();
}
start().catch(e => root.replaceChildren(el('p', { class: 'fatal' }, e.message)));
