import { newKeys, pubOut, pairMac, openBox, randomId, readCode } from './protocol.js';
const $ = (id) => document.getElementById(id);
const WHY = { unknown_terminal: 'Мак не знает такой терминал', terminal_closed: 'Терминал закрыт', confirm_expired: 'Подтверждение устарело, отправь ещё раз', bad_text: 'Пустой или слишком длинный текст' };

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
const send = (body) => (outQ = outQ.then(async () => { if (ws?.readyState === 1) ws.send(await box.seal(body)); }).catch((e) => say(e.message)));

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
    macOn = answered = false; needAgain(); state('Нет связи');
    if (link && !document.hidden) setTimeout(() => ws === me && connect(), retry = Math.min(retry * 2, 15000));
  };
}
async function onFrame(raw) {
  const f = JSON.parse(raw);
  if (f.relay) {
    macOn = f.relay === 'mac-on'; if (!macOn) answered = false; needAgain(); state(macOn ? 'Мак на связи' : 'Мак не на связи');
    if (macOn && pairing) return ws.send(JSON.stringify({ pair: pairing.hello }));
    if (macOn && link) { send({ t: 'list' }); if (term) send({ t: 'watch', term }); }
    return;
  }
  let m; try { m = await box.open(f); } catch { return; }
  if (m.t === 'paired' && pairing) { link = pairing.link; pairing = null; await put('link', link); $('code').value = ''; $('pairMsg').textContent = ''; $('back').hidden = true; term = null; $('screen').textContent = ''; show(); state('Мак на связи'); send({ t: 'list' }); }
  if (m.t === 'push_key') subscribe(m.key);
  if (m.t === 'push_ok') { $('pushMsg').textContent = ''; $('pushOn').hidden = true; }
  if (m.t === 'list') { if (!answered) pushState(); answered = true; needAgain(); drawTerms(m.items); }
  if (m.t === 'screen' && m.term === term) {
    // Терминал высокий и часто полупустой: длинные пустоты на телефоне сжимаем
    $('screen').textContent = m.text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n')
      .replace(/([─━═╌])\1{11,}/g, (s) => s.slice(0, 12)); toEnd();
  }
  if (m.t === 'closed' && m.term === term) { drafts[term] = $('text').value; term = null; $('text').value = ''; head(); $('screen').textContent = 'Терминал закрыт на маке. Другой можно выбрать в меню.'; }
  if (m.t === 'need_confirm' && sent.has(m.id)) ask({ id: m.id }, `Запустить в «${titles[m.term] || m.term}» эту команду?`, m.text, 'Запустить');
  if (m.t === 'ok') done(m.id);
  if (m.t === 'error') { say(WHY[m.why] || `Мак отказал: ${m.why}`); sent.delete(m.id); if (pending === m.id) pending = null; }
}
// Держим конец на виду, пока человек сам не отлистал вверх
let atEnd = true;
const toEnd = () => { if (atEnd) $('screen').scrollTop = $('screen').scrollHeight; };
$('screen').onscroll = () => { const el = $('screen'); atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
new ResizeObserver(toEnd).observe($('screen'));
function done(id) {
  // Поле чистим только когда мак подтвердил — иначе текст потеряется
  if (pending === id && $('text').value === sent.get(id)) $('text').value = '';
  for (const k in drafts) if (drafts[k] === sent.get(id)) delete drafts[k];
  if (pending === id) pending = null;
  sent.delete(id); say('');
}
function ask(what, title, text, yes) {
  setFull(false); asking = what; $('askTitle').textContent = title; $('askText').textContent = text; $('askText').hidden = !text;
  $('askYes').textContent = yes; $('ask').hidden = false; $('askYes').focus();
}
// У каждого терминала свой черновик: набранное не уйдёт в чужой проект
const drafts = {};
function pick(id) {
  if (id !== term) { if (term) drafts[term] = $('text').value; $('text').value = drafts[id] || ''; if (asking) $('askNo').onclick(); }
  term = id; head(); atEnd = true; $('screen').textContent = ''; send({ t: 'watch', term });
}
function drawTerms(items) {
  titles = Object.fromEntries(items.map((t) => [t.id, t.title])); head();
  $('mark').hidden = !items.some((t) => t.wait && t.id !== term);
  if (wanted) { const w = items.find((t) => t.id === wanted && t.alive); wanted = null; if (w) { $('menu').close(); pick(w.id); } }
  $('terms').replaceChildren(...items.map((t) => {
    const b = document.createElement('button');
    const dot = document.createElement('span'); dot.className = t.wait ? 'dot wait' : 'dot';
    b.append(dot, t.title); b.disabled = !t.alive; b.className = t.alive ? '' : 'off';
    b.setAttribute('aria-label', `${t.title}, ${!t.alive ? 'закрыт на маке' : t.wait ? 'ждёт тебя' : t.work ? 'работает' : 'открыт'}`);
    b.setAttribute('aria-pressed', String(t.id === term));
    b.onclick = () => { say(''); pick(t.id); drawTerms(items); $('menu').close(); };
    return b;
  }));
  if (!term) { const first = items.find((t) => t.alive); if (first) { say(''); pick(first.id); drawTerms(items); } else $('screen').textContent = 'На маке нет открытых терминалов.'; }
}
function post(text, fromField) {
  if (!macOn) return say('Мак не на связи, не отправлено');
  if (!term) return say('Сначала выбери терминал');
  if (!text.trim() || (fromField && pending)) return;
  const id = randomId(); sent.set(id, text); if (fromField) pending = id;
  send({ t: 'send', term, id, text });
  setTimeout(() => { if (sent.has(id) && asking?.id !== id) { say('Мак не ответил. Проверь экран, прежде чем повторять'); sent.delete(id); if (pending === id) pending = null; } }, 10000);
}
const SIZES = [12, 14, 16, 18, 20, 23, 26, 30];
let size = SIZES.includes(+localStorage.size) ? +localStorage.size : 18;
function setSize(step) {
  const i = Math.min(SIZES.length - 1, Math.max(0, SIZES.indexOf(size) + step));
  size = localStorage.size = SIZES[i]; size = +size;
  document.documentElement.style.setProperty('--size', `${size}px`);
  $('smaller').disabled = i === 0; $('bigger').disabled = i === SIZES.length - 1; toEnd();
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
$('askYes').onclick = () => { send({ t: 'confirm', id: asking.id }); asking = null; $('ask').hidden = true; };
$('askNo').onclick = () => { if (asking.id) { sent.delete(asking.id); if (pending === asking.id) pending = null; } asking = null; $('ask').hidden = true; };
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
  await Promise.allSettled(['./', 'protocol.js'].map((u) => fetch(u, { cache: 'reload' })));
  location.replace(location.pathname);
};
checkUpdate();

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { camOff(); if (!pairing) ws?.close(); return; } // свёрнут — мак должен знать, что его не видят
  checkUpdate();
  if (link && !pairing && ws?.readyState !== 1) connect();
});
$('install').hidden = !(/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone);
show();
if (link) { box = await boxFor(link); connect(); }
