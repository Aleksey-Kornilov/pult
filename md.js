// Разметка ответов Claude. Собираем узлами, без innerHTML: текст не может стать кодом страницы.
const el = (t, cls, ...kids) => { const e = document.createElement(t); if (cls) e.className = cls; e.append(...kids); return e; };
export function copyBtn(text, label = 'Копировать') {
  const b = el('button', 'copy', label);
  b.onclick = async () => { try { await navigator.clipboard.writeText(text); b.textContent = 'Скопировано'; } catch { b.textContent = 'Не вышло'; } setTimeout(() => { b.textContent = label; }, 1500); };
  return b;
}
const INLINE = /(`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|(?<![\w*])\*([^*\n]+)\*(?![\w*])|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)»"]+[^\s<>)»".,:;!?])/;
export function inline(s) {
  const out = [];
  for (let m; (m = INLINE.exec(s)); s = s.slice(m.index + m[0].length)) {
    if (m.index) out.push(s.slice(0, m.index));
    if (m[1]) out.push(el('code', '', m[2]));
    else if (m[3]) out.push(el('strong', '', ...inline(m[3])));
    else if (m[4]) out.push(el('em', '', ...inline(m[4])));
    else { const a = el('a', '', m[5] || m[7]); a.href = m[6] || m[7]; a.target = '_blank'; a.rel = 'noopener noreferrer'; out.push(a); }
  }
  if (s) out.push(s);
  return out;
}
const LI = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/, FENCE = /^\s*(`{3,}|~{3,})/, HEAD = /^(#{1,6})\s+(.*)$/, ROW = /^\s*\|.*\|\s*$/;
const cells = (r) => r.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
export function markdown(src) {
  const L = src.split('\n'), out = document.createDocumentFragment();
  for (let i = 0; i < L.length;) {
    const l = L[i]; let m;
    if (!l.trim()) { i++; continue; }
    if ((m = FENCE.exec(l))) {
      const code = [], pad = /^\s*/.exec(l)[0].length; i++;
      while (i < L.length && !L[i].trim().startsWith(m[1])) code.push(L[i++].replace(new RegExp(`^\\s{0,${pad}}`), ''));
      i++; const text = code.join('\n'); out.append(el('div', 'code', copyBtn(text), el('pre', '', text))); continue;
    }
    if ((m = HEAD.exec(l))) { out.append(el(m[1].length < 3 ? 'h2' : 'h3', '', ...inline(m[2]))); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.append(el('hr')); i++; continue; }
    if (ROW.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1] || '')) {
      const t = el('table', '', el('tr', '', ...cells(l).map((c) => el('th', '', ...inline(c))))); i += 2;
      while (i < L.length && ROW.test(L[i])) t.append(el('tr', '', ...cells(L[i++]).map((c) => el('td', '', ...inline(c)))));
      out.append(el('div', 'table', t)); continue;
    }
    if (/^\s*>/.test(l)) { const q = []; while (i < L.length && /^\s*>/.test(L[i])) q.push(L[i++].replace(/^\s*>\s?/, '')); out.append(el('blockquote', '', markdown(q.join('\n')))); continue; }
    if ((m = LI.exec(l))) {
      const p = [m[3]], d = Math.min(3, Math.floor(m[1].length / 2)); i++;
      while (i < L.length && /^\s+\S/.test(L[i]) && !LI.test(L[i]) && !FENCE.test(L[i])) p.push(L[i++].trim());
      out.append(el('div', `li d${d}`, el('span', 'mark', /\d/.test(m[2]) ? m[2] : '•'), el('div', '', ...inline(p.join(' '))))); continue;
    }
    const p = []; while (i < L.length && L[i].trim() && !(p.length && (LI.test(L[i]) || FENCE.test(L[i]) || HEAD.test(L[i]) || ROW.test(L[i])))) p.push(L[i++]);
    out.append(el('p', '', ...inline(p.join('\n'))));
  }
  return out;
}
