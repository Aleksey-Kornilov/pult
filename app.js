import { markdown, copyBtn } from './md.js';
import { makeSender, makeGetter } from './files.js';
import { newKeys, pubOut, pairMac, openBox, randomId, readCode } from './protocol.js';
const $ = (id) => document.getElementById(id);
const WHY = { gone: 'файла на маке уже нет или он изменился, попроси прислать заново', no_space: 'На маке не хватает места', bad_file: 'Мак принимает только фото и видео', too_big: 'Файл больше 20 ГБ, такой не передать', disk: 'Мак не смог записать файл', unknown_command: 'Мак ещё не умеет принимать файлы: обнови программу на маке', busy: 'Эта переписка открыта на маке в другом окне', open_failed: 'Мак не смог открыть терминал', bad_open: 'Мак не умеет открывать терминалы: обнови программу', unknown_terminal: 'Мак не знает такой терминал', terminal_closed: 'Терминал закрыт', confirm_expired: 'Подтверждение устарело, отправь ещё раз', bad_text: 'Пустой или слишком длинный текст' };

const db = await new Promise((ok, fail) => {
  const r = indexedDB.open('pult', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
});
const kv = (mode, f) => new Promise((ok, fail) => {
  const tx = db.transaction('kv', mode), q = f(tx.objectStore('kv'));
  tx.oncomplete = () => ok(q.result); tx.onerror = () => fail(tx.error);
});
const get = (k) => kv('readonly', (s) => s.get(k)), put = (k, v) => kv('readwrite', (s) => s.put(v, k));

// Терминал, на который нажали в уведомлении
let wanted = new URLSearchParams(location.search).get('t');
let link = await get('link'), box, ws, retry = 1000, macOn = false, term = null, asking = null, pending = null, pairing = null;
const sent = new Map();
let inQ = Promise.resolve(), outQ = Promise.resolve();
const say = (t) => { $('msg').textContent = t; };
let titles = {};
// Наверху — открытый проект, а если связи нет, то об этом
const head = () => { $('now').textContent = macOn ? (titles[term] || 'Выбери терминал') : $('state').textContent; };
const state = (t) => { $('state').textContent = t; head(); };
const countersFor = (l) => ({ load: async () => (await get(`counters:${l.macPub}`)) || {}, save: (c) => put(`counters:${l.macPub}`, c) });
const boxFor = (l) => openBox({ role: 'phone', priv: l.priv, peerPub: l.macPub, channel: l.channel, counters: countersFor(l) });
const send = (body, bytes) => (outQ = outQ.then(async () => { if (ws?.readyState === 1) ws.send(await box.seal(body, bytes)); }).catch((e) => say(e.message)));

// «Связать заново» прячем, пока мак отвечает: место нужнее переписке
let answered = false;
const needAgain = () => { $('again').hidden = macOn && answered; };
function show() { $('pair').hidden = !!link; $('work').hidden = !link; needAgain(); if (!link) state('Не связан'); }

function connect(target = link) {
  if (!target) return;
  const old = ws; ws = null; old?.close();
  const me = ws = new WebSocket(`${target.relay}/ws?role=phone&ch=${target.channel}`);
  me.onopen = () => { retry = 1000; };
  me.onmessage = (e) => { inQ = inQ.then(() => onFrame(e.data)).catch(() => {}); };
  me.onclose = () => {
    if (ws !== me) return;
    macOn = answered = false; needAgain(); state('Нет связи'); files.offline(); gets.offline();
    if (link && !document.hidden) setTimeout(() => ws === me && connect(), retry = Math.min(retry * 2, 15000));
  };
}
async function onFrame(raw) {
  const f = JSON.parse(raw);
  if (f.relay) {
    macOn = f.relay === 'mac-on'; if (!macOn) answered = false; needAgain(); state(macOn ? 'Мак на связи' : 'Мак не на связи');
    if (macOn && pairing) return ws.send(JSON.stringify({ pair: pairing.hello }));
    if (macOn && link) { send({ t: 'list' }); if (term) look(true); files.online(); gets.online(); } else { files.offline(); gets.offline(); }
    return;
  }
  let m; try { m = await box.open(f); } catch { return; }
  if (m.t === 'paired' && pairing) { link = pairing.link; pairing = null; await put('link', link); $('code').value = ''; $('pairMsg').textContent = ''; $('back').hidden = true; term = null; note(''); show(); state('Мак на связи'); send({ t: 'list' }); }
  if (m.t === 'push_key') subscribe(m.key);
  if (m.t === 'push_ok') { $('pushMsg').textContent = ''; $('pushOn').hidden = true; }
  if (m.t === 'list') { if (!answered) pushState(); answered = true; needAgain(); drawTerms(m.items); }
  if (m.t === 'screen' && m.term === term) {
    // Терминал высокий и часто полупустой: длинные пустоты на телефоне сжимаем
    $('screen').textContent = m.text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n')
      .replace(/([─━═╌])\1{11,}/g, (s) => s.slice(0, 12)); toEnd();
  }
  if (m.t === 'chat' && m.term === term) onChat(m);
  if (m.t === 'closed' && m.term === term) { drafts[term] = $('text').value; term = null; $('text').value = ''; head(); note('Терминал закрыт на маке. Другой можно выбрать в меню.'); }
  if (m.t === 'need_confirm' && sent.has(m.id)) ask({ id: m.id }, `Запустить в «${titles[m.term] || m.term}» эту команду?`, m.text, 'Запустить');
  if (m.t === 'ok') done(m.id);
  if (m.t === 'file_at' || m.t === 'file_ok') return files.onMac(m);
  if (m.t === 'gifts') return drawGifts(m.items);
  if (m.t === 'bit') return gets.onMac(m);
  if (m.t === 'error' && (files.onError(m) || gets.onError(m))) return;
  if (m.t === 'error') { say(WHY[m.why] || `Мак отказал: ${m.why}`); sent.delete(m.id); if (pending === m.id) pending = null; if (opening && ['busy', 'open_failed', 'bad_open'].includes(m.why)) opening = null; }
}
// Чат: переписка из файла, листается без мака
let mode = 'chat', chat = { sid: null, first: 0, next: 0, loading: false };
let chatEnd = true;
const box2 = $('chat');
const chatDown = () => { box2.scrollTop = box2.scrollHeight; };
function setMode(m) {
  mode = m; const s = m === 'screen';
  document.body.classList.toggle('scr', s); $('screen').hidden = !s; box2.hidden = s; if (s) $('down').hidden = true;
  document.body.classList.toggle('pickOne', menuNow && s);
  $('mode').setAttribute('aria-label', s ? 'Показать переписку' : 'Показать экран терминала');
}
function note(t) { box2.replaceChildren(); $('screen').textContent = t; if (t) { const p = document.createElement('p'); p.className = 'sep'; p.textContent = t; box2.append(p); } chat = { sid: null, first: 0, next: 0, loading: false }; $('busy').hidden = $('choice').hidden = $('down').hidden = true; }
// again — та же переписка после обрыва связи: место, где читал, не теряем
function look(again, fresh) { if (!again) { note(''); atEnd = chatEnd = true; setMode('chat'); } send({ t: 'watch', term, mode, fresh: !!fresh }); }
// Claude показал выбор: сами открываем экран со стрелками, потом возвращаемся в чат
let menuNow = false, auto = false;
function followMenu(on) {
  menuNow = on;
  if (on && mode === 'chat' && chatEnd && !auto) { auto = true; $('mode').onclick(); }
  else if (!on) { if (auto && mode === 'screen') $('mode').onclick(); auto = false; }
  document.body.classList.toggle('pickOne', on && mode === 'screen');
}
$('mode').onclick = () => { if (!term) return; setMode(mode === 'chat' ? 'screen' : 'chat'); note(''); atEnd = chatEnd = true; send({ t: 'watch', term, mode }); };
$('choice').onclick = () => $('mode').onclick();
$('down').onclick = () => { chatEnd = true; chatDown(); };
function bubble(text) { const d = document.createElement('div'); d.className = 'me sent'; d.textContent = text; box2.append(d); chatEnd = true; chatDown(); setTimeout(() => d.remove(), 120000); }
function nodes(items) {
  const f = document.createDocumentFragment();
  for (const x of items) {
    if (x.r === 'act') {
      let g = f.lastElementChild;
      if (!g?.classList.contains('act')) { g = document.createElement('details'); g.className = 'act'; g.append(document.createElement('summary')); f.append(g); }
      addAct(g, x.text); continue;
    }
    const d = document.createElement(x.r === 'out' ? 'pre' : 'div'); d.className = x.r;
    if (x.r === 'claude') d.append(markdown(x.text), copyBtn(x.text, 'Копировать ответ')); else d.textContent = x.text;
    f.append(d);
  }
  return f;
}
function addAct(g, text) { const d = document.createElement('div'); d.textContent = text; g.append(d); g.firstChild.textContent = `Действия: ${g.children.length - 1} · ${text}`; }
function onChat(m) {
  if (m.none) { if (mode === 'chat') { if (menuNow) auto = true; setMode('screen'); send({ t: 'watch', term, mode }); } return; }
  if (m.older) {
    chat.loading = false; if (m.sid !== chat.sid || m.from + m.items.length !== chat.first) return;
    const h = box2.scrollHeight, top = box2.scrollTop; box2.prepend(nodes(m.items)); chat.first = m.from; box2.scrollTop = top + box2.scrollHeight - h; return;
  }
  let items = m.items;
  if (m.reset && m.sid === chat.sid && m.from <= chat.next) { items = items.slice(chat.next - m.from); } // вернулись: дописываем только новое
  else if (m.reset) { box2.replaceChildren(); chat = { sid: m.sid, first: m.from, next: m.from, loading: false }; }
  else if (m.sid !== chat.sid || m.from !== chat.next) return look();
  if (items.some((x) => x.r === 'me')) box2.querySelectorAll('.sent').forEach((d) => d.remove());
  const last = box2.lastElementChild;
  while (last?.classList.contains('act') && items[0]?.r === 'act') { addAct(last, items[0].text); items = items.slice(1); }
  const wait = box2.querySelector('.sent'); if (wait) wait.before(nodes(items)); else box2.append(nodes(items));
  chat.next = m.from + m.items.length;
  if (chatEnd) chatDown(); else if (items.length) $('down').hidden = false;
}
box2.onscroll = () => {
  chatEnd = box2.scrollHeight - box2.scrollTop - box2.clientHeight < 60; if (chatEnd) $('down').hidden = true; else $('down').hidden = false;
  if (box2.scrollTop < 600 && chat.sid && chat.first > 0 && !chat.loading) { chat.loading = true; send({ t: 'older', term, sid: chat.sid, before: chat.first }); }
};
new ResizeObserver(() => { if (chatEnd) chatDown(); }).observe(box2);
// Держим конец на виду, пока человек сам не отлистал вверх
let atEnd = true;
const toEnd = () => { if (atEnd) $('screen').scrollTop = $('screen').scrollHeight; };
$('screen').onscroll = () => { const el = $('screen'); atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
new ResizeObserver(toEnd).observe($('screen'));
function done(id) {
  // Поле чистим только когда мак подтвердил — иначе текст потеряется
  if (pending === id && $('text').value === sent.get(id)) $('text').value = '';
  if (sent.has(id) && mode === 'chat') bubble(sent.get(id));
  for (const k in drafts) if (drafts[k] === sent.get(id)) delete drafts[k];
  if (pending === id) pending = null;
  sent.delete(id); say('');
}
// Касание, которым открыли вопрос, не должно на него же и ответить
let askAt = 0;
const early = (e) => e?.isTrusted && performance.now() - askAt < 450;
function ask(what, title, text, yes, alt = '') {
  $('askAlt').textContent = alt; $('askAlt').hidden = !alt;
  setFull(false); asking = what; $('askTitle').textContent = title; $('askText').textContent = text; $('askText').hidden = !text;
  $('askYes').textContent = yes; askAt = performance.now(); if (!$('ask').open) $('ask').showModal(); $('askYes').focus();
}
// У каждого терминала свой черновик: набранное не уйдёт в чужой проект
const drafts = {};
function pick(id, fresh) {
  if (id !== term) { if (term) drafts[term] = $('text').value; $('text').value = drafts[id] || ''; if (asking) $('askNo').onclick(); }
  menuNow = auto = false; term = id; head(); look(false, fresh);
}
let opening = null;
function askOpen(t, items) {
  $('menu').close(); const n = items.filter((x) => x.alive).length;
  ask({ open: t.id }, `Открыть «${t.title}» на маке?`, n >= 4 ? `Уже открыто: ${n}. У мака мало памяти, лучше сначала закрыть лишние.` : '', 'Продолжить разговор', 'Начать новый');
}
function openTerm(id, how) {
  if (!macOn) return say('Мак не на связи');
  opening = id; say('Открываю на маке…'); send({ t: 'open', term: id, id: randomId(), how });
  setTimeout(() => { if (opening === id) { opening = null; say('Терминал не открылся. Возможно, мак ждёт входа в систему'); } }, 25000);
}
function drawTerms(items) {
  if (term && !items.some((t) => t.id === term)) term = null; // проект убрали из списка на маке
  titles = Object.fromEntries(items.map((t) => [t.id, t.title])); head();
  const cur = items.find((t) => t.id === term);
  $('busy').hidden = !cur?.work || mode === 'screen'; followMenu(!!cur?.menu); $('choice').hidden = !menuNow || mode === 'screen';
  $('mark').hidden = !items.some((t) => t.wait && t.id !== term);
  const now = items.find((t) => t.id === term && t.alive);
  $('closeTerm').hidden = !now; $('closeTerm').textContent = now ? `Закрыть «${now.title}»` : '';
  $('closeTerm').onclick = () => { $('menu').close(); ask({ close: now.id }, `Закрыть «${now.title}» на маке?`, cur?.work ? 'Claude сейчас работает, его работа прервётся.' : 'Переписка сохранится, её можно будет продолжить.', 'Закрыть'); };
  if (opening && items.some((t) => t.id === opening && t.alive)) { const id = opening; opening = null; say(''); pick(id, true); }
  if (wanted) { const w = items.find((t) => t.id === wanted && t.alive); wanted = null; if (w) { $('menu').close(); pick(w.id); } }
  $('terms').replaceChildren(...items.map((t) => {
    const b = document.createElement('button');
    const dot = document.createElement('span'); dot.className = t.wait ? 'dot wait' : 'dot';
    b.append(dot, t.title); b.className = t.alive ? '' : 'off';
    b.setAttribute('aria-label', `${t.title}, ${!t.alive ? 'закрыт, нажми, чтобы открыть' : t.wait ? 'ждёт тебя' : t.work ? 'работает' : 'открыт'}`);
    b.setAttribute('aria-pressed', String(t.id === term));
    b.onclick = () => { if (!t.alive) return askOpen(t, items); say(''); pick(t.id); drawTerms(items); $('menu').close(); };
    return b;
  }));
  if (!term) { const first = items.find((t) => t.alive); if (first) { say(''); pick(first.id); drawTerms(items); } else note('На маке нет открытых терминалов.'); }
}
function post(text, fromField) {
  if (!macOn) return say('Мак не на связи, не отправлено');
  if (!term) return say('Сначала выбери терминал');
  if (!text.trim() || (fromField && pending)) return;
  const id = randomId(); sent.set(id, text); if (fromField) pending = id;
  send({ t: 'send', term, id, text });
  setTimeout(() => { if (sent.has(id) && asking?.id !== id) { say('Мак не ответил. Проверь экран, прежде чем повторять'); sent.delete(id); if (pending === id) pending = null; } }, 10000);
}
// Фото и видео: уходят на мак по очереди, готовые пути дописываем в сообщение того терминала, куда отправляли
const mb = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} КБ` : n < 1e9 ? `${Math.round(n / 1e6)} МБ` : `${(n / 1e9).toFixed(1).replace('.', ',')} ГБ`);
let awake = null, waking = false, fileNote = 0;
async function keepAwake(on) { // иначе айфон погасит экран и остановит передачу
  if (on && waking) return;
  try {
    if (!on) { const a = awake; awake = null; return await a?.release(); }
    if (document.hidden || (awake && !awake.released)) return;
    waking = true; awake = await navigator.wakeLock?.request('screen');
  } catch { /* не умеет — передача всё равно идёт */ } finally { if (on) waking = false; }
  if (on && !files.busy() && !gets.busy()) keepAwake(false);
}
const files = makeSender({
  send, why: (w) => WHY[w] || `Мак отказал: ${w}`,
  show(s) {
    clearTimeout(fileNote); $('files').hidden = false; $('fileBar').hidden = $('fileStop').hidden = false; $('fileBar').value = s.size ? s.done / s.size : 0; keepAwake(true);
    $('fileText').textContent = `${s.total > 1 ? `${s.n} из ${s.total} · ` : ''}${s.name} · ${s.wait ? 'жду связи, продолжу с этого места' : `${mb(s.done)} из ${mb(s.size)}`}. Не сворачивай пульт`;
  },
  end({ ok, bad, stopped }) {
    keepAwake(false); $('fileBar').hidden = $('fileStop').hidden = true;
    for (const id of new Set(ok.map((f) => f.term))) {
      const add = ok.filter((f) => f.term === id).map((f) => f.path).join('\n'), old = id === term ? $('text').value : drafts[id] || '';
      const text = `${old.trim() ? `${old.trimEnd()}\n` : ''}Файлы с телефона:\n${add}\n`; // не с «/»: Claude принял бы путь за команду
      if (id === term) $('text').value = text; else drafts[id] = text;
    }
    const where = ok[0] && ok[0].term !== term ? `, пути ждут в «${titles[ok[0].term] || ok[0].term}»` : ', пути уже в сообщении: допиши, что сделать, и нажми «Отправить»';
    $('fileText').textContent = [ok.length ? `На маке: ${ok.length}${where}` : '', ...bad.map((b) => `${b.name}: ${b.why}`), stopped ? 'Отправка отменена' : ''].filter(Boolean).join('. ');
    if (!bad.length) fileNote = setTimeout(() => { $('files').hidden = true; }, 15000);
  },
});
$('attach').onclick = () => { if (!macOn) return say('Мак не на связи'); if (!term) return say('Сначала выбери терминал'); if (gets.busy()) return say('Дождись, пока скачается файл с мака'); say(''); $('pickFiles').value = ''; $('pickFiles').click(); };
$('pickFiles').onchange = () => { if (term) files.add([...$('pickFiles').files], term); };
$('fileStop').onclick = () => files.stop();
// Файлы с мака: строка с кнопкой, потом просмотр. Храним один, последний: память айфона не бесконечна
let gifts = [], have = null, giftBad = {}, viewUrl = null;
const giftText = (g) => {
  const from = titles[g.term] ? ` · ${titles[g.term]}` : '';
  return giftBad[g.id] ? `${g.name}: ${giftBad[g.id]}` : `${g.name} · ${mb(g.size)}${from}`;
};
const gets = makeGetter({
  send, why: (w) => WHY[w] || `Мак отказал: ${w}`,
  show(s) {
    keepAwake(true); const row = document.getElementById(`gift-${s.id}`); if (!row?.querySelector('progress')) return;
    row.querySelector('progress').value = s.done / s.size;
    row.querySelector('p').textContent = `${gifts.find((g) => g.id === s.id)?.name || 'Файл'} · ${s.wait ? 'жду связи, продолжу с этого места' : `${mb(s.done)} из ${mb(s.size)}`}`;
  },
  done(g, blob) { keepAwake(false); have = { id: g.id, name: g.name, type: g.type, blob }; drawGifts(gifts); if (!document.querySelector('dialog[open]') && document.activeElement !== $('text')) view(); },
  fail(g, why) { keepAwake(false); giftBad[g.id] = why; drawGifts(gifts); },
});
function drawGifts(items) {
  gifts = items; if (gets.busy() && !items.some((g) => g.id === gets.id())) { gets.stop(); keepAwake(false); }
  if (have && !items.some((g) => g.id === have.id) && !$('viewer').open) have = null;
  $('gifts').hidden = !items.length;
  $('gifts').replaceChildren(...items.toReversed().map((g) => {
    const row = document.createElement('div'), p = document.createElement('p'), go = document.createElement('button'), x = document.createElement('button'), now = gets.id() === g.id;
    row.id = `gift-${g.id}`; row.className = 'gift'; p.textContent = giftText(g);
    go.textContent = now ? 'Отменить' : have?.id === g.id ? 'Открыть' : giftBad[g.id] ? 'Повторить' : 'Посмотреть'; if (!now) go.className = 'main';
    go.onclick = () => {
      if (gets.id() === g.id) { gets.stop(); keepAwake(false); return drawGifts(gifts); }
      if (have?.id === g.id) return view();
      if (!macOn) return say('Мак не на связи');
      if (gets.busy() || files.busy()) return say('Дождись, пока закончится передача другого файла');
      say(''); $('text').blur(); delete giftBad[g.id]; have = null; gets.get(g); drawGifts(gifts);
    };
    x.textContent = '✕'; x.setAttribute('aria-label', `Убрать «${g.name}» из списка`);
    x.onclick = () => { if (!macOn) return say('Мак не на связи'); send({ t: 'gift_drop', id: g.id }); drawGifts(gifts.filter((y) => y.id !== g.id)); };
    row.append(p, go, x);
    if (now) { const bar = document.createElement('progress'); bar.max = 1; bar.value = 0; bar.setAttribute('aria-label', 'Скачивание файла'); row.append(bar); }
    return row;
  }));
  if (gets.busy()) gets.redraw();
}
function view() {
  if (!have) return;
  viewUrl = URL.createObjectURL(have.blob); $('viewName').textContent = have.name; $('viewMsg').textContent = '';
  const kind = have.type.split('/')[0], el = document.createElement(kind === 'video' ? 'video' : kind === 'image' ? 'img' : 'p');
  if (kind === 'video') { el.controls = el.playsInline = true; el.preload = 'auto'; el.setAttribute('aria-label', have.name); } else if (kind === 'image') el.alt = have.name;
  else el.textContent = 'Файл скачан. Нажми кнопку ниже, чтобы открыть его в другой программе.';
  if (el.tagName !== 'P') { el.onerror = () => { $('viewMsg').textContent = 'Айфон не смог показать этот файл. Попробуй сохранить его.'; }; el.src = viewUrl; }
  $('viewBox').replaceChildren(el); $('viewer').showModal();
}
$('viewer').onclose = () => { $('viewBox').querySelector('video')?.pause(); $('viewBox').replaceChildren(); URL.revokeObjectURL(viewUrl); viewUrl = null; };
$('viewX').onclick = () => $('viewer').close();
$('viewSave').onclick = async () => {
  if (!have) return;
  const f = new File([have.blob], have.name, { type: have.type });
  if (navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') $('viewMsg').textContent = `Не получилось: ${e.message}`; } return; }
  const a = document.createElement('a'); a.href = viewUrl; a.download = have.name; a.click();
};
const SIZES = [12, 14, 16, 18, 20, 23, 26, 30];
let size = SIZES.includes(+localStorage.size) ? +localStorage.size : 18;
function setSize(step) {
  const i = Math.min(SIZES.length - 1, Math.max(0, SIZES.indexOf(size) + step));
  size = localStorage.size = SIZES[i]; size = +size;
  document.documentElement.style.setProperty('--size', `${size}px`);
  $('smaller').disabled = i === 0; $('bigger').disabled = i === SIZES.length - 1; toEnd(); if (chatEnd) chatDown();
}
$('smaller').onclick = () => setSize(-1); $('bigger').onclick = () => setSize(1); setSize(0);
function setFull(on) {
  document.body.classList.toggle('full', on); $('full').setAttribute('aria-label', on ? 'Свернуть' : 'Переписка во весь экран');
  $('full').setAttribute('aria-pressed', String(on)); toEnd();
}
$('full').onclick = () => setFull(!document.body.classList.contains('full'));
$('menuBtn').onclick = () => $('menu').showModal();
$('menuX').onclick = () => $('menu').close();
$('menu').onclick = (e) => { if (e.target === $('menu') && e.clientX > $('menu').getBoundingClientRect().right) $('menu').close(); };
$('form').onsubmit = (e) => { e.preventDefault(); post($('text').value, true); };
$('quick').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.say) return post(b.dataset.say, false);
  if (!macOn || !term) return say('Мак не на связи или терминал не выбран');
  send({ t: 'key', term, id: randomId(), key: b.dataset.key });
};
$('ask').oncancel = (e) => { e.preventDefault(); $('askNo').onclick(); };
$('askAlt').onclick = (e) => { if (early(e) || !asking) return; const id = asking.open; asking = null; $('ask').close(); openTerm(id, 'new'); };
$('askYes').onclick = (e) => { if (early(e) || !asking) return; if (asking.open) openTerm(asking.open, 'continue'); else if (asking.close) send({ t: 'close', term: asking.close, id: randomId() }); else send({ t: 'confirm', id: asking.id }); asking = null; $('ask').close(); };
$('askNo').onclick = (e) => { if (early(e) || !asking) return; if (asking.id) { sent.delete(asking.id); if (pending === asking.id) pending = null; } asking = null; $('ask').close(); };
async function pairWith(text) {
  const c = readCode(text);
  if (!c) { $('pairMsg').textContent = 'Это не похоже на код пульта'; return; }
  $('pairMsg').textContent = 'Связываю…';
  const k = await newKeys(false), pub = await pubOut(k.publicKey);
  const l = { relay: c.relay, channel: c.channel, macPub: c.macPub, priv: k.privateKey };
  box = await boxFor(l);
  const mine = pairing = { link: l, hello: { pub, mac: await pairMac(c.secret, c.channel, pub, c.macPub) } };
  connect(l);
  setTimeout(async () => {
    if (pairing !== mine) return;
    pairing = null; if (link) { box = await boxFor(link); connect(); }
    $('pairMsg').textContent = 'Мак не принял код. Проверь, что агент запущен, и возьми новый код';
  }, 8000);
}
$('doPair').onclick = () => pairWith($('code').value);

let stream = null;
function camOff() { stream?.getTracks().forEach((t) => t.stop()); stream = null; $('cam').srcObject = null; $('cam').hidden = true; $('scan').textContent = 'Сканировать QR'; }
// Чтение QR загружаем только сейчас: в обычной работе чужого кода на странице нет
const loadQr = () => globalThis.jsQR || new Promise((ok, fail) => {
  const s = document.createElement('script'); s.src = 'jsqr.js'; s.onload = ok; s.onerror = () => fail(new Error('load')); document.head.append(s);
});
$('scan').onclick = async () => {
  if (stream) return camOff();
  $('pairMsg').textContent = '';
  try {
    await loadQr();
    const mine = stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    const v = $('cam'); v.srcObject = mine; v.hidden = false; $('scan').textContent = 'Закрыть камеру'; await v.play();
    const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
    for (let turn = 0; stream === mine; turn++) {
      if (v.videoWidth) {
        // По очереди: середина кадра без потери чёткости и кадр целиком
        const W = v.videoWidth, H = v.videoHeight, mid = turn % 2 === 0, side = Math.min(W, H);
        const w = mid ? side : W, h = mid ? side : H, k = Math.min(1, 1100 / Math.max(w, h));
        cv.width = w * k; cv.height = h * k; cx.drawImage(v, (W - w) / 2, (H - h) / 2, w, h, 0, 0, cv.width, cv.height);
        const hit = globalThis.jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: 'dontInvert' });
        if (hit && readCode(hit.data)) { camOff(); return pairWith(hit.data); }
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  } catch (e) {
    camOff();
    $('pairMsg').textContent = e.name === 'NotAllowedError' ? 'Нет доступа к камере. Разреши его или вставь код текстом' : 'Камера не открылась. Вставь код текстом';
  }
};
// Старую связку не стираем, пока новая не удалась
$('again').onclick = () => { $('menu').close(); $('pairMsg').textContent = ''; $('pair').hidden = false; $('work').hidden = true; $('back').hidden = false; };
$('back').onclick = () => { camOff(); $('pairMsg').textContent = ''; $('pair').hidden = true; $('work').hidden = false; };
// Уведомления. Подписку подтверждаем при каждом входе: айфон иногда молча меняет её адрес
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
if (canPush) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.onmessage = (e) => { wanted = e.data?.term || null; if (macOn) send({ t: 'list' }); };
}
function pushState() {
  if (!canPush) return;
  if (Notification.permission === 'granted') send({ t: 'push_key' }); else $('pushOn').hidden = false;
}
$('pushOn').onclick = async () => {
  if (await Notification.requestPermission() !== 'granted') { $('pushMsg').textContent = 'Уведомления запрещены. Разреши их в Настройках айфона → Уведомления → Пульт'; return; }
  $('pushMsg').textContent = 'Включаю…'; send({ t: 'push_key' });
};
async function subscribe(key) {
  if (!key) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (await get('pushKey') !== key) await (await reg.pushManager.getSubscription())?.unsubscribe();
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await put('pushKey', key); send({ t: 'push_sub', sub: sub.toJSON() });
  } catch (e) { $('pushOn').hidden = false; $('pushMsg').textContent = `Не получилось включить уведомления: ${e.message}`; }
}

// Новая версия: сравниваем номер, сохранённая айфоном копия не мешает
const verOf = (s) => /app\.js\?v=(\d+)/.exec(s)?.[1];
async function checkUpdate() {
  try {
    const html = await (await fetch('./', { cache: 'reload' })).text(), v = verOf(html);
    if (v && v !== verOf(import.meta.url)) $('update').hidden = false;
  } catch { /* нет сети — проверим в следующий раз */ }
}
$('update').onclick = async () => {
  await Promise.allSettled(['./', 'protocol.js', 'md.js', 'files.js'].map((u) => fetch(u, { cache: 'reload' })));
  location.replace(location.pathname);
};
checkUpdate();

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { camOff(); if (!pairing) ws?.close(); return; } // свёрнут — мак должен знать, что его не видят
  checkUpdate(); if (files.busy() || gets.busy()) keepAwake(true);
  if (link && !pairing && ws?.readyState !== 1) connect();
});
$('install').hidden = !(/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone);
show();
if (link) { box = await boxFor(link); connect(); }
