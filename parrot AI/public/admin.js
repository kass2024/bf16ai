import { $, el, api, toast, dialog, field, form, date, money, applyBrand } from '/common.js';
const root = $('#root'), MODE = { fast: 'Fast', think: 'Thinking', pro: 'Pro', uncensored: 'Uncensored' }; let o, tab = 'Overview';
const act = async (f, ok) => { try { await f(); if (ok) toast(ok); await load(); } catch (e) { toast(e.message, true); } };
const inp = (name, value, p = {}) => el('input', { name, value: String(value ?? ''), ...p });
const table = (head, rows, none) => rows.length ? el('div', { class: 'table' }, el('table', {}, el('thead', {}, el('tr', {}, head.map(h => el('th', {}, h)))), el('tbody', {}, rows.map(r => el('tr', {}, r.map(c => el('td', {}, c))))))) : el('p', { class: 'muted' }, none);
const exportBtn = (type, label) => el('a', { class: 'button', href: '/api/admin/export?type=' + type }, label);
function secretField(label, input) {
  input.type = 'password';
  const wrap = el('span', { class: 'secret-field' });
  const toggle = el('button', { type: 'button', class: 'secret-toggle', 'aria-label': 'Show key', 'aria-pressed': 'false', title: 'Show key' });
  toggle.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">'
    + '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.8"/>'
    + '<circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.8"/>'
    + '<path class="eye-slash" d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
  toggle.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    toggle.classList.toggle('active', !showing);
    toggle.setAttribute('aria-pressed', String(!showing));
    toggle.setAttribute('aria-label', showing ? 'Show key' : 'Hide key');
    toggle.title = showing ? 'Show key' : 'Hide key';
  });
  wrap.append(input, toggle);
  return el('label', { class: 'field' }, el('span', {}, label), wrap);
}
function balanceSuffix(balance, provider) {
  if (!balance) return '';
  if (!balance.ok) return ' Balance check: ' + (balance.error || 'unavailable') + '.';
  if (provider === 'deepseek') {
    const infos = balance.balances || [], usd = infos.find(x => String(x.currency).toUpperCase() === 'USD') || infos[0];
    return usd ? ` Available: ${usd.currency} ${usd.total_balance}.` : '';
  }
  return balance.available_usd != null ? ` Available credit: $${Number(balance.available_usd).toFixed(2)}.` : '';
}
function setDeepSeekBalance(balance, main, meta) {
  main.classList.remove('bad');
  if (!balance) { main.textContent = 'Not checked'; meta.textContent = ''; return; }
  if (!balance.ok) { main.textContent = 'Unavailable'; main.classList.add('bad'); meta.textContent = balance.error || 'Could not fetch the DeepSeek balance.'; return; }
  const infos = Array.isArray(balance.balances) ? balance.balances : [];
  const primary = infos.find(item => String(item.currency).toUpperCase() === 'USD') || infos[0];
  if (!primary) { main.textContent = 'No balance returned'; meta.textContent = ''; return; }
  const total = Number(primary.total_balance);
  const amount = Number.isFinite(total) ? (String(primary.currency).toUpperCase() === 'USD' ? '$' + total.toFixed(2) : primary.currency + ' ' + total.toFixed(2)) : primary.currency + ' ' + primary.total_balance;
  main.textContent = amount + (balance.is_available === false ? ' (unavailable)' : ' available');
  if (balance.is_available === false) main.classList.add('bad');
  meta.textContent = infos.map(item => `${item.currency} total ${item.total_balance} · granted ${item.granted_balance} · topped up ${item.topped_up_balance}`).join(' | ') + (balance.checked_at ? ' · checked ' + new Date(balance.checked_at).toLocaleString() : '');
}
function setBf16Balance(balance, main, meta) {
  main.classList.remove('bad');
  if (!balance) { main.textContent = 'Not checked'; meta.textContent = ''; return; }
  if (!balance.ok) { main.textContent = 'Unavailable'; main.classList.add('bad'); meta.textContent = balance.error || 'Could not fetch the bf16.ai balance.'; return; }
  main.textContent = (balance.available_usd != null ? '$' + Number(balance.available_usd).toFixed(2) + ' available' : 'Balance not returned')
    + (balance.reserved_usd != null ? ' · $' + Number(balance.reserved_usd).toFixed(2) + ' reserved' : '');
  const detail = [];
  if (balance.tier) detail.push('Tier ' + balance.tier);
  if (balance.concurrency_limit != null) detail.push('Concurrency ' + Number(balance.concurrency_in_use || 0) + '/' + balance.concurrency_limit);
  if (balance.checked_at) detail.push('checked ' + new Date(balance.checked_at).toLocaleString());
  meta.textContent = detail.join(' · ');
}
async function load() {
  try { o = await api('/api/admin/overview'); } catch (e) { if (e.status === 401 || e.status === 403) return location.href = '/'; throw e; }
  applyBrand(o.settings); document.title = `Admin · ${o.settings.brand}`; await draw().catch(e => toast(e.message, true));
}
async function draw() {
  const pending = o.payments.filter(p => p.status === 'pending').length;
  const body = el('section');
  const tabs = ['Overview', 'Providers', 'Payments', 'Customers', 'Resellers', 'Vouchers', 'Plans', 'Settings'];
  const label = t => t === 'Payments' && pending ? `Payments (${pending})` : t === 'Resellers' && (o.pendingApplications + o.payoutsPending) ? `Resellers (${o.pendingApplications + o.payoutsPending})` : t;
  root.replaceChildren(el('main', { class: 'admin' }, el('header', {}, el('h1', {}, 'Admin'), el('a', { href: '/' }, 'Back to chat')),
    !o.keySet && el('p', { class: 'note' }, `One or more AI providers are not connected yet. ${o.keys?.deepseek ? '' : 'Add DEEPSEEK_API_KEY. '}${o.keys?.bf16 ? '' : 'Add BF16_API_KEY. '}Put them in the .env file, then restart.`),
    el('nav', { class: 'tabs' }, tabs.map(t => el('button', { 'aria-pressed': String(t === tab), onclick: () => { tab = t; draw().catch(e => toast(e.message, true)); } }, label(t)))), body));
  const content = await TABS[tab]();
  body.append(...[content].flat().filter(x => x !== '' && x != null && x !== false));
}
const TABS = {
  Overview: () => [
    el('p', { class: 'muted' }, 'Last 30 days unless marked'),
    el('dl', { class: 'stats' }, [
      ['Customers', o.users], ['Paying now', o.paying], ['Resellers', o.resellers], ['Referred customers', o.referrals],
      ['AI requests (30d)', o.answers], ['API requests (30d)', o.apiRequests],
      ['Approved payments (30d)', money(o.revenue, o.settings.currency)], ['All-time revenue', money(o.revenueAll, o.settings.currency)],
      ['AI cost, at most (30d)', money(o.cost, 'USD')], ['Commissions earned', money(o.commissions, o.settings.currency)],
      ['Pending payouts', o.payoutsPending], ['Active vouchers', o.vouchersActive]
    ].map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, String(v))))),
    !!o.topPlans?.length && el('div', {}, el('h2', {}, 'Revenue by plan (30 days)'), table(['Plan', 'Payments', 'Amount'], o.topPlans.map(p => [p.name, String(p.n), money(p.amount, o.settings.currency)]), '')),
    el('div', { class: 'row' }, exportBtn('users', 'Customers CSV'), exportBtn('payments', 'Payments CSV'), exportBtn('usage', 'Usage CSV'), exportBtn('commissions', 'Commissions CSV'), exportBtn('payouts', 'Payouts CSV')),
    o.lastError && el('p', { class: 'note' }, `Last AI provider problem (${new Date(o.lastError.at).toLocaleString()}): ${o.lastError.text}`)
  ].filter(Boolean),
  Providers: async () => {
    const p = await api('/api/admin/providers');
    const ds = p.deepseek, bf = p.bf16;
    const dsBalanceMain = el('strong'), dsBalanceMeta = el('small', { class: 'hint' });
    setDeepSeekBalance(ds.balance, dsBalanceMain, dsBalanceMeta);
    const dsRefresh = el('button', { type: 'button', class: 'ghost', onclick: async () => {
      dsRefresh.disabled = true;
      try { const r = await api('/api/admin/providers/deepseek/balance', {}); setDeepSeekBalance(r.balance, dsBalanceMain, dsBalanceMeta); toast('DeepSeek balance refreshed.'); }
      catch (e) { toast(e.message, true); } finally { dsRefresh.disabled = false; }
    } }, 'Refresh balance');
    const dsCard = el('article', { class: 'card' },
      el('h2', {}, 'DeepSeek main account'),
      el('p', { class: 'muted' }, 'Set the DeepSeek API key once for every standard route (Fast, Thinking and Pro). The key is encrypted at rest and shown only to signed-in administrators.'),
      form([
        field('Base URL', inp('base_url', ds.base_url || 'https://api.deepseek.com', { type: 'url', required: true })),
        secretField('DeepSeek API key', inp('api_key', ds.api_key || '', { autocomplete: 'new-password', maxLength: 2048, placeholder: 'sk-...' })),
        el('p', { class: 'muted' }, ds.has_key ? `Saved key is ${ds.source === 'database' ? 'encrypted in the provider store' : 'loaded from the environment'}. Use the eye icon to view or edit it.` : 'No DeepSeek key is stored yet.')
      ], 'Save DeepSeek account', async f => {
        const r = await api('/api/admin/providers/deepseek', { base_url: f.base_url.value, api_key: f.api_key.value });
        if (typeof r.deepseek?.api_key === 'string') f.api_key.value = r.deepseek.api_key;
        toast('DeepSeek main account saved.' + balanceSuffix(r.deepseek.balance, 'deepseek'));
        await load();
      }),
      el('div', { class: 'account-credit' }, el('div', {}, el('span', { class: 'eyebrow' }, 'Main account credit balance'), dsBalanceMain, dsBalanceMeta), dsRefresh));
    const bfBalanceMain = el('strong'), bfBalanceMeta = el('small', { class: 'hint' });
    setBf16Balance(bf.balance, bfBalanceMain, bfBalanceMeta);
    const bfRefresh = el('button', { type: 'button', class: 'ghost', onclick: async () => {
      bfRefresh.disabled = true;
      try { const r = await api('/api/admin/providers/bf16/balance', {}); setBf16Balance(r.balance, bfBalanceMain, bfBalanceMeta); toast('bf16.ai balance refreshed.'); }
      catch (e) { toast(e.message, true); } finally { bfRefresh.disabled = false; }
    } }, 'Refresh balance');
    const bfCard = el('article', { class: 'card' },
      el('h2', {}, 'bf16.ai account (uncensored models)'),
      el('p', { class: 'muted' }, 'Set the bf16.ai API key for the Uncensored route. The key is encrypted at rest and shown only to signed-in administrators. Saving a new key checks it against bf16.ai first.'),
      form([
        field('Base URL', inp('base_url', bf.base_url || 'https://api.bf16.ai/v1', { type: 'url', required: true })),
        secretField('bf16.ai API key', inp('api_key', bf.api_key || '', { autocomplete: 'new-password', maxLength: 2048, placeholder: 'sk-bf16-v1-...' })),
        el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'include_cost', checked: !!bf.include_cost }), 'Request settled USD cost with X-BF16-Include-Cost'),
        el('p', { class: 'muted' }, bf.has_key ? 'Saved key is encrypted in the provider store. Use the eye icon to view or edit it.' : 'No bf16.ai key is stored yet.')
      ], 'Save bf16.ai account', async f => {
        const r = await api('/api/admin/providers/bf16', { base_url: f.base_url.value, api_key: f.api_key.value, include_cost: f.include_cost.checked });
        if (typeof r.bf16?.api_key === 'string') f.api_key.value = r.bf16.api_key;
        toast('bf16.ai account saved.' + balanceSuffix(r.bf16.balance, 'bf16'));
        await load();
      }),
      el('div', { class: 'account-credit' }, el('div', {}, el('span', { class: 'eyebrow' }, 'Account balance'), bfBalanceMain, bfBalanceMeta), bfRefresh));
    const routeRows = p.routes.map(r => [
      r.mode, r.provider === 'deepseek' ? 'DeepSeek' : 'bf16.ai', el('code', {}, r.model),
      `$${Number(r.cost.miss).toFixed(3)} / $${Number(r.cost.hit).toFixed(3)} / $${Number(r.cost.out).toFixed(2)}`,
      [r.thinking && 'thinking', r.vision && 'vision', r.web && 'web search'].filter(Boolean).join(', ') || 'Text only'
    ]);
    return [
      el('p', { class: 'muted' }, 'These are the same upstream provider accounts used by the main Bf16Tech project. Saved keys take precedence over the .env file and are encrypted in the application database.'),
      dsCard, bfCard,
      el('article', { class: 'card' },
        el('h2', {}, 'Configured models and resale cost'),
        el('p', { class: 'muted' }, 'Wholesale cost per 1M tokens (input / cached / output) is used to count each plan\'s AI budget. Set plan prices and budgets in the Plans tab.'),
        table(['Mode', 'Provider', 'Model', 'Wholesale cost (in / cached / out)', 'Capabilities'], routeRows, 'No model routes configured.'))
    ];
  },
  Payments: () => [table(['Date', 'Customer', 'Plan', 'Amount', 'Reference', 'Status'], o.payments.map(p => [date(p.created), p.email, p.plan, money(p.amount, p.currency), p.reference,
    p.status === 'pending' ? el('div', { class: 'row' }, el('button', { class: 'primary', onclick: () => act(() => api('/api/admin/payment', { id: p.id, approve: true }), 'Approved for 30 days.') }, 'Approve'), el('button', { onclick: () => act(() => api('/api/admin/payment', { id: p.id, approve: false }), 'Rejected.') }, 'Reject')) : p.status]), 'No payments yet. When a customer pays, their reference appears here for you to check and approve.'),
    el('div', { class: 'row' }, exportBtn('payments', 'Export payments CSV'))],
  Customers: async () => {
    const out = el('div'), s = inp('q', '', { type: 'search', placeholder: 'Search name or email', 'aria-label': 'Search customers' });
    const list = async () => {
      const users = await api('/api/admin/users?q=' + encodeURIComponent(s.value));
      out.replaceChildren(table(['Customer', 'Plan', 'AI cost this period', 'Reseller', 'Joined', ''], users.map(x => [el('span', {}, el('strong', {}, x.name), el('br'), x.email, x.suspended ? ' (suspended)' : ''), x.plan + (x.plan_expires && x.plan !== 'Free' ? ` until ${date(x.plan_expires)}` : ''), `$${x.used.toFixed(3)} of $${x.budget.toFixed(2)}`, x.reseller ? `${x.commission}%` : (x.referred_by ? 'Referred' : '—'), date(x.created), el('button', { onclick: () => manage(x) }, 'Manage')]), 'No customers found.'));
    };
    s.addEventListener('input', () => list().catch(e => toast(e.message, true)));
    await list();
    return [s, out, el('div', { class: 'row' }, exportBtn('users', 'Export customers CSV'))];
  },
  Resellers: async () => {
    const r = await api('/api/admin/resellers'), out = el('div');
    const pendingApps = r.applications.filter(a => a.status === 'pending');
    out.append(el('h2', {}, 'Reseller applications'));
    out.append(table(['Applicant', 'Message', 'Applied', ''], pendingApps.map(a => [
      el('span', {}, el('strong', {}, a.name), el('br'), a.email), a.message || '—', date(a.created),
      el('div', { class: 'row' },
        el('button', { class: 'primary', onclick: () => approveApp(a) }, 'Approve'),
        el('button', { onclick: () => act(() => api('/api/admin/reseller', { action: 'reject', id: a.id }), 'Application rejected.') }, 'Reject'))
    ]), 'No pending applications.'));
    const pendingPayouts = r.payouts.filter(p => p.status === 'pending');
    out.append(el('h2', {}, 'Payout requests'));
    out.append(table(['Date', 'Reseller', 'Amount', 'Method', 'Details', ''], pendingPayouts.map(p => [
      date(p.created), el('span', {}, el('strong', {}, p.name), el('br'), p.email), money(p.amount, o.settings.currency), p.method, p.details,
      el('div', { class: 'row' },
        el('button', { class: 'primary', onclick: () => act(() => api('/api/admin/reseller', { action: 'payout', id: p.id, approve: true }), 'Payout marked as paid.') }, 'Mark paid'),
        el('button', { class: 'danger', onclick: () => act(() => api('/api/admin/reseller', { action: 'payout', id: p.id, approve: false }), 'Payout rejected.') }, 'Reject'))
    ]), 'No pending payout requests.'));
    out.append(el('h2', {}, 'Resellers'));
    out.append(table(['Reseller', 'Code', 'Commission', 'Referrals', 'Earned', 'Available', ''], r.resellers.map(x => [
      el('span', {}, el('strong', {}, x.name), el('br'), x.email, x.suspended ? ' (suspended)' : ''), x.ref_code, `${x.commission}%`, String(x.referrals),
      money(x.earned, o.settings.currency), money(x.available, o.settings.currency),
      el('button', { onclick: () => manageReseller(x, r.defaultCommission) }, 'Edit')
    ]), 'No resellers yet. Approve an application or enable a customer in the Customers tab.'));
    const history = r.payouts.filter(p => p.status !== 'pending');
    if (history.length) {
      out.append(el('h2', {}, 'Payout history'));
      out.append(table(['Date', 'Reseller', 'Amount', 'Method', 'Status', 'Handled'], history.map(p => [date(p.created), el('span', {}, p.name, el('br'), p.email), money(p.amount, o.settings.currency), p.method, p.status, p.handled ? date(p.handled) : ''])));
    }
    out.append(el('div', { class: 'row' }, exportBtn('commissions', 'Commissions CSV'), exportBtn('payouts', 'Payouts CSV')));
    return out;
  },
  Vouchers: async () => {
    const v = await api('/api/admin/vouchers');
    const planSel = el('select', { name: 'planId' }, o.plans.map(p => el('option', { value: String(p.id) }, p.name)));
    const create = form([
      el('div', { class: 'grid' }, field('Plan', planSel), field('Days', inp('days', 30, { type: 'number', min: '1', max: '3650', required: true })), field('How many', inp('count', 1, { type: 'number', min: '1', max: '50', required: true })), field('Expires after days (0 = never)', inp('expiresDays', 0, { type: 'number', min: '0', max: '3650' }))),
      field('Note (optional)', inp('note', '', { maxLength: 200 }))
    ], 'Create vouchers', async f => {
      const r = await api('/api/admin/vouchers', { planId: Number(f.planId.value), days: Number(f.days.value), count: Number(f.count.value), expiresDays: f.expiresDays.value, note: f.note.value });
      dialog('Voucher codes', el('p', {}, 'Give these codes to customers. Each one works once.'), el('div', { class: 'plain pay' }, r.codes.join('\n')),
        el('div', { class: 'row' }, el('button', { class: 'primary', onclick: async e => { try { await navigator.clipboard.writeText(r.codes.join('\n')); e.target.textContent = 'Copied'; } catch { toast('Copying is blocked by your browser.', true); } } }, 'Copy all')));
      await load();
    });
    const rows = v.vouchers.map(x => [x.code, x.plan, `${x.days} days`, x.status + (x.expires ? ` · expires ${date(x.expires)}` : ''), x.redeemer_email || '—', date(x.created),
      x.status === 'active' ? el('button', { class: 'danger', onclick: () => act(() => api('/api/admin/vouchers', { action: 'revoke', id: x.id }), 'Voucher revoked.') }, 'Revoke') : '']);
    return [
      el('p', { class: 'muted' }, `Active: ${v.counts.active} · Redeemed: ${v.counts.redeemed} · Expired: ${v.counts.expired} · Revoked: ${v.counts.revoked}`),
      el('article', { class: 'card' }, create),
      table(['Code', 'Plan', 'Length', 'Status', 'Redeemed by', 'Created', ''], rows, 'No vouchers yet.')
    ];
  },
  Plans: () => o.plans.map(p => el('article', { class: 'card' }, form([el('h2', {}, p.name), el('div', { class: 'grid' }, field('Name', inp('name', p.name)), field(`Price per 30 days (${o.settings.currency})`, inp('price', p.price, { type: 'number', min: '0', step: 'any', disabled: p.id === 1 })), field('AI budget per customer, 30 days (USD)', inp('budget', p.budget / 1e6, { type: 'number', min: '0', step: 'any' }))),
    field('Description', inp('description', p.description)), el('div', { class: 'row' }, ...Object.entries(MODE).map(([k, n]) => el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'm_' + k, checked: p.modes.split(',').includes(k) }), n)), el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'web', checked: !!p.web }), 'Web search'), el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'images', checked: !!p.images }), 'Images'), el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'api', checked: !!p.api }), 'API access'))], 'Save plan', async f => {
    await api('/api/admin/plan', { id: p.id, name: f.name.value, price: f.price.value, budget: f.budget.value, description: f.description.value, modes: Object.keys(MODE).filter(k => f['m_' + k].checked), web: f.web.checked, images: f.images.checked, api: f.api.checked }); toast('Plan saved.'); await load();
  }))),
  Settings: () => {
    const s = o.settings, area = (n, rows) => { const t = el('textarea', { name: n, rows }); t.value = s[n]; return t; };
    const num = n => inp(n, s[n], { type: 'number', min: '0', step: 'any' });
    return form([el('div', { class: 'grid' }, field('Brand name', inp('brand', s.brand)), field('Currency', inp('currency', s.currency, { maxLength: 8 })), field('Brand colour', inp('accent', s.accent, { type: 'color' })), field('Support contact', inp('contact', s.contact))), field('Headline on the welcome page', inp('tagline', s.tagline)),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'signup_open', checked: s.signup_open === '1' }), 'Allow new sign-ups'),
      field('How customers pay you (bank, mobile money, payment link)', area('payment_instructions', 4)),
      el('h2', {}, 'Reseller program and API'),
      el('div', { class: 'grid' },
        el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'reseller_apply_open', checked: s.reseller_apply_open === '1' }), 'Allow reseller applications'),
        field('Default reseller commission (%)', num('reseller_commission')),
        field(`Minimum reseller payout (${s.currency})`, num('reseller_payout_min')),
        el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'api_open', checked: s.api_open === '1' }), 'Allow customer API keys')),
      field('Assistant instructions', area('system_prompt', 7)), field('Terms of service', area('terms', 10)), field('Privacy policy', area('privacy', 10))], 'Save settings', async f => {
        const BOOL = ['signup_open', 'reseller_apply_open', 'api_open'], d = {};
        for (const k of Object.keys(s)) d[k] = BOOL.includes(k) ? (f[k].checked ? '1' : '0') : f[k].value;
        await api('/api/admin/settings', d); toast('Settings saved.'); await load();
      });
  }
};
function approveApp(a) {
  const d = dialog('Approve reseller', el('p', { class: 'muted' }, `${a.name} · ${a.email}`),
    form([field('Commission (%)', inp('commission', o.settings.reseller_commission || '20', { type: 'number', min: '0', max: '100', step: '0.1', required: true }))], 'Approve', async f => {
      await api('/api/admin/reseller', { action: 'approve', id: a.id, commission: Number(f.commission.value) });
      d.close(); toast('Reseller approved.'); await load();
    }));
}
function manageReseller(x, fallback) {
  const d = dialog(x.name, el('p', { class: 'muted' }, x.email),
    form([
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'active', checked: !!x.reseller }), 'Approved reseller'),
      field('Commission (%)', inp('commission', x.commission || fallback || 0, { type: 'number', min: '0', max: '100', step: '0.1' }))
    ], 'Save', async f => {
      await api('/api/admin/reseller', { action: 'set', id: x.id, value: f.active.checked, commission: Number(f.commission.value) });
      d.close(); toast('Reseller updated.'); await load();
    }));
}
function manage(x) {
  const sel = el('select', { name: 'plan' }, o.plans.map(p => el('option', { value: String(p.id) }, p.name))); sel.value = x.plan_id;
  const d = dialog(x.name, el('p', { class: 'muted' }, x.email), form([el('div', { class: 'grid' }, field('Plan', sel), field('Days', inp('days', 30, { type: 'number', min: '1', max: '3650' })))], 'Set plan', async f => { await api('/api/admin/user', { id: x.id, action: 'plan', planId: Number(f.plan.value), days: f.days.value }); d.close(); toast('Plan updated.'); load(); }),
    el('hr'),
    el('details', {}, el('summary', {}, 'Reseller settings'),
      el('p', { class: 'muted' }, x.reseller ? `Reseller code: ${x.ref_code}` : 'Enable this customer to resell and earn commission.'),
      form([
        el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'reseller', checked: !!x.reseller }), 'Approved reseller'),
        field('Commission (%)', inp('commission', x.commission || o.settings.reseller_commission || 0, { type: 'number', min: '0', max: '100', step: '0.1' }))
      ], 'Save reseller settings', async f => {
        await api('/api/admin/user', { id: x.id, action: 'reseller', value: f.reseller.checked, commission: Number(f.commission.value) });
        d.close(); toast('Reseller settings saved.'); load();
      })),
    el('hr'), el('div', { class: 'row' }, el('button', { onclick: async () => { try { const r = await api('/api/admin/user', { id: x.id, action: 'reset' }); d.close(); dialog('New password', el('p', {}, `Give this to ${x.name}. It is shown only once.`), el('p', { class: 'plain pay' }, r.password)); } catch (e) { toast(e.message, true); } } }, 'Reset password'),
      el('button', { class: 'danger', onclick: () => { d.close(); act(() => api('/api/admin/user', { id: x.id, action: 'suspend', value: !x.suspended }), x.suspended ? 'Account restored.' : 'Account suspended.'); } }, x.suspended ? 'Restore account' : 'Suspend account')));
}
load().catch(e => root.replaceChildren(el('p', { class: 'fatal' }, e.message)));
