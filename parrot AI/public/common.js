export const $ = (s, r = document) => r.querySelector(s);
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter(k => k != null && k !== false));
  return e;
}
export async function api(path, data, method) {
  const r = await fetch(path, data === undefined && !method ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Could not reach the server.'), { status: r.status });
  return j;
}
export function toast(text, bad) {
  const t = el('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, text);
  document.body.append(t); setTimeout(() => t.remove(), 4500);
}
export function dialog(title, ...kids) {
  const d = el('dialog', {}, el('div', { class: 'dialog-head' }, el('h2', {}, title), el('button', { class: 'icon', 'aria-label': 'Close', onclick: () => d.close() }, '✕')), ...kids);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  document.body.append(d); d.showModal(); return d;
}
export const field = (label, input) => el('label', { class: 'field' }, el('span', {}, label), input);
export function form(fields, button, onsubmit) {
  const err = el('p', { class: 'error', role: 'alert' }), b = el('button', { class: 'primary', type: 'submit' }, button);
  return el('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = ''; b.disabled = true;
    try { await onsubmit(e.target.elements, e.target); } catch (x) { err.textContent = x.message; } finally { b.disabled = false; }
  } }, ...fields, err, b);
}
export const date = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export const money = (n, c) => `${c} ${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
export function applyBrand(c) {
  document.documentElement.style.setProperty('--accent', c.accent);
  const [r, g, b] = [1, 3, 5].map(i => parseInt(c.accent.slice(i, i + 2), 16));
  document.documentElement.style.setProperty('--on-accent', r * .299 + g * .587 + b * .114 > 150 ? '#111' : '#fff');
}

// ---- Markdown. Everything is escaped first, so answers can never inject HTML.
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function inline(s) {
  const keep = [], hold = h => `\u0001${keep.push(h) - 1}\u0002`;
  s = s.replace(/[\u0001\u0002]/g, '').replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, t, c) => hold(`<code>${esc(c.trim())}</code>`));
  s = s.replace(/!?\[([^\]\n]*)\]\((https?:\/\/[^\s)]+(?:\([^\s)]*\)[^\s)]*)?)(?:\s+"[^"]*")?\)/g, (_, t, u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t || u)}</a>`));
  s = s.replace(/https?:\/\/[^\s<>\u0001\u0002]+[^\s<>\u0001\u0002.,;:!?)\]'"*]/g, u => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`));
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!|~])/g, (_, c) => hold(esc(c)));
  s = esc(s).replace(/\*\*(?=\S)([\s\S]+?)\*\*/g, '<strong>$1</strong>').replace(/~~(?=\S)([\s\S]+?)~~/g, '<del>$1</del>')
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>');
  for (let i = 0; i < 3 && s.includes('\u0001'); i++) s = s.replace(/\u0001(\d+)\u0002/g, (_, n) => keep[n]);
  return s;
}
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const cells = l => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
function blocks(lines) {
  let out = '', i = 0;
  while (i < lines.length) {
    const l = lines[i]; let m;
    if (!l.trim()) { i++; continue; }
    if (m = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(l)) {
      const code = [], end = new RegExp(`^\\s*${m[1][0]}{${m[1].length},}\\s*$`), ind = /^\s*/.exec(l)[0].length; i++;
      while (i < lines.length && !end.test(lines[i])) code.push(lines[i++].replace(new RegExp(`^\\s{0,${ind}}`), '')); i++;
      out += `<div class="code"><div class="code-head"><span>${esc(m[2] || 'text')}</span><button type="button" data-copy>Copy</button></div><pre><code>${esc(code.join('\n'))}</code></pre></div>`; continue;
    }
    if (m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(l)) { const n = Math.min(6, m[1].length + 1); out += `<h${n}>${inline(m[2])}</h${n}>`; i++; continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l)) { out += '<hr>'; i++; continue; }
    if (/^\s{0,3}>/.test(l)) { const b = []; while (i < lines.length && /^\s{0,3}>/.test(lines[i])) b.push(lines[i++].replace(/^\s{0,3}>\s?/, '')); out += `<blockquote>${blocks(b)}</blockquote>`; continue; }
    if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] || '') && (lines[i + 1] || '').includes('|')) {
      out += `<div class="table"><table><thead><tr>${cells(l).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>`; i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) out += `<tr>${cells(lines[i++]).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`;
      out += '</tbody></table></div>'; continue;
    }
    if (m = LIST.exec(l)) {
      const base = m[1].length, ord = /\d/.test(m[2]), items = [];
      while (i < lines.length) {
        const x = LIST.exec(lines[i]);
        if (x && x[1].length <= base + 1 && x[1].length >= base) {
          if (/\d/.test(x[2]) !== ord) break;
          items.push([x[3]]); i++;
        } else if (!lines[i].trim()) {
          const n = lines[i + 1] || '', nx = LIST.exec(n);
          if (n.trim() && (/^\s*/.exec(n)[0].length > base || (nx && nx[1].length === base && /\d/.test(nx[2]) === ord))) { items.at(-1).push(''); i++; } else break;
        } else if (/^\s*/.exec(lines[i])[0].length > base) { items.at(-1).push(lines[i++].replace(new RegExp(`^\\s{0,${base + 2 + (ord ? 1 : 0)}}`), '')); } else break;
      }
      out += `<${ord ? `ol start="${parseInt(m[2])}"` : 'ul'}>${items.map(b => `<li>${blocks(b).replace(/^<p>([\s\S]*?)<\/p>/, '$1')}</li>`).join('')}</${ord ? 'ol' : 'ul'}>`; continue;
    }
    const p = [l]; i++;
    while (i < lines.length && lines[i].trim() && !/^\s*(`{3,}|~{3,}|#{1,6}\s|>)/.test(lines[i]) && !LIST.test(lines[i])) p.push(lines[i++]);
    out += `<p>${inline(p.join('\n').trim()).replace(/\n/g, '<br>')}</p>`;
  }
  return out;
}
export const markdown = s => blocks(s.replace(/\r/g, '').replace(/\t/g, '    ').split('\n'));
