import { $, el, api, applyBrand } from '/common.js';
const c = await api('/api/config'), l = await api('/api/legal'), terms = location.pathname === '/terms';
applyBrand(c); const t = terms ? 'Terms of service' : 'Privacy policy'; document.title = `${t} · ${c.brand}`;
$('#root').append(el('a', { href: '/' }, `← ${c.brand}`), el('h1', {}, t), el('div', { class: 'plain' }, terms ? l.terms : l.privacy));
