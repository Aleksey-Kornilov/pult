// Отправка файлов на мак: кусками, по одному файлу, с продолжением после обрыва.
// Мак подтверждает, сколько байт записал; после обрыва спрашиваем его и продолжаем с этого места.
import { b64 } from './protocol.js';
export const PART = 180 * 1024; // с шифром и base64 — под предел почтальона 256 КБ
const GAP_MS = 40;              // почтальон пропускает 30 конвертов в секунду, оставляем запас на команды
const MAX_AHEAD = 3e6, QUIET_MS = 45_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Одинаковый файл получает одинаковый номер: выбрал его заново — мак продолжит начатое
async function fileId(file, term) {
  const head = new TextEncoder().encode(JSON.stringify([term, file.name, file.size]));
  const a = new Uint8Array(await file.slice(0, 65536).arrayBuffer()), z = new Uint8Array(await file.slice(-65536).arrayBuffer());
  const all = new Uint8Array(head.length + a.length + z.length); all.set(head); all.set(a, head.length); all.set(z, head.length + a.length);
  return b64(await crypto.subtle.digest('SHA-256', all)).slice(0, 32);
}

export function makeSender({ send, show, end, why, part = PART, gap = GAP_MS, quiet = QUIET_MS }) {
  let queue = [], cur = null, total = 0, ok = [], bad = [], online = true, epoch = 0, pumping = false, dog = null, starting = false;
  const draw = () => cur && show({ name: cur.file.name, done: cur.acked, size: cur.file.size, n: total - queue.length, total, wait: !online });
  const watch = () => { clearTimeout(dog); if (cur && online) dog = setTimeout(ask, quiet); }; // мак замолчал — спросить заново
  function ask() {
    if (!cur || !online) return;
    cur.ready = false; cur.e = ++epoch; watch(); draw();
    send({ t: 'file', id: cur.id, term: cur.term, e: cur.e, name: cur.file.name, size: cur.file.size, mod: cur.file.lastModified || 0 });
  }
  async function next() {
    if (cur || starting) return;
    const job = queue.shift();
    if (!job) { clearTimeout(dog); if (total) { const r = { ok, bad, stopped: false }; ok = []; bad = []; total = 0; end(r); } return; }
    starting = true;
    let id = null; try { if (!job.file.size) throw new Error('empty'); id = await fileId(job.file, job.term); } catch { /* айфон не отдал файл */ }
    starting = false;
    if (!job.off) { if (id) { cur = { ...job, id, acked: 0, sent: 0, ready: false, at: 0, speed: 0 }; draw(); return ask(); } bad.push({ name: job.file.name, why: 'айфон не отдал файл, выбери его ещё раз' }); }
    next();
  }
  function finish(res) { if (res.path) ok.push({ term: cur.term, path: res.path }); else bad.push({ name: cur.file.name, why: res.why }); cur = null; next(); }
  // Вперёд шлём не больше, чем канал проглотит за 5 секунд: конверт старше двух минут мак не примет
  const ahead = () => Math.max(4 * part, Math.min(MAX_AHEAD, cur.speed * 5));
  async function pump() {
    if (pumping) return; pumping = true;
    try {
      while (cur?.ready && online && cur.sent < cur.file.size && cur.sent - cur.acked < ahead()) {
        const me = cur, e = cur.e, at = cur.sent; let bytes;
        try { bytes = new Uint8Array(await me.file.slice(at, at + part).arrayBuffer()); } catch { if (cur === me) finish({ why: 'айфон закрыл доступ к файлу, выбери его ещё раз' }); continue; }
        if (cur !== me || me.e !== e || !me.ready) continue;
        me.sent = at + bytes.length;
        await Promise.all([send({ t: 'part', id: me.id, term: me.term, e, at }, bytes), sleep(gap)]);
      }
    } finally { pumping = false; }
  }
  return {
    busy: () => !!cur || starting || queue.length > 0,
    add(list, term) { for (const file of list) queue.push({ file, term }); total += list.length; draw(); next(); },
    online() { online = true; if (cur) ask(); },
    offline() { if (!online) return; online = false; clearTimeout(dog); if (cur) { cur.ready = false; draw(); } },
    onMac(m) {
      if (!cur || m.id !== cur.id || m.e !== cur.e) return;
      if (m.t === 'file_ok') return finish({ path: m.path });
      if (m.back) return ask();
      const now = performance.now();
      if (!cur.ready) { cur.ready = true; cur.sent = m.at; } else if (m.at > cur.acked && now > cur.at) cur.speed = cur.speed * 0.6 + 0.4 * (m.at - cur.acked) / ((now - cur.at) / 1000);
      cur.acked = m.at; cur.at = now; watch(); draw(); pump();
    },
    onError(m) { if (!cur || m.id !== cur.id) return false; finish({ why: why(m.why) }); return true; },
    stop() {
      if (cur) send({ t: 'file_drop', id: cur.id, term: cur.term });
      queue.forEach((j) => { j.off = true; }); queue = []; cur = null; clearTimeout(dog);
      const r = { ok, bad, stopped: true }; ok = []; bad = []; total = 0; end(r);
    },
  };
}

// Обратный путь: файл с мака. Просим куски по порядку, после обрыва продолжаем с того места, где остановились.
export function makeGetter({ send, show, done, fail, why, part = PART, ahead = 6, quiet = 20_000 }) {
  let cur = null, online = true, epoch = 0, dog = null;
  const draw = () => show({ id: cur.id, done: cur.got, size: cur.size, wait: !online });
  function pump() {
    while (cur.asked < cur.size && cur.asked - cur.got < ahead * part) { send({ t: 'get', id: cur.id, e: cur.e, at: cur.asked, n: part }); cur.asked += part; }
  }
  function ask() {
    clearTimeout(dog); if (!cur || !online) return;
    cur.e = ++epoch; cur.asked = cur.got; dog = setTimeout(ask, quiet); draw(); pump();
  }
  const over = () => { const me = cur; cur = null; clearTimeout(dog); return me; };
  return {
    busy: () => !!cur, id: () => cur?.id, redraw: () => cur && draw(),
    get(item) { if (cur) return; cur = { ...item, got: 0, asked: 0, parts: [] }; draw(); ask(); },
    online() { online = true; ask(); },
    offline() { if (!online) return; online = false; clearTimeout(dog); if (cur) draw(); },
    onMac(m) {
      if (!cur || m.id !== cur.id || m.e !== cur.e || m.at !== cur.got || !m.bytes?.length) return;
      cur.parts.push(new Blob([m.bytes])); cur.got += m.bytes.length; // кусок уходит из памяти страницы в хранилище браузера
      clearTimeout(dog); dog = setTimeout(ask, quiet); draw();
      if (cur.got >= cur.size) { const me = over(); return done(me, new Blob(me.parts, { type: me.type })); }
      pump();
    },
    onError(m) { if (!cur || m.id !== cur.id) return false; fail(over(), why(m.why)); return true; },
    stop() { if (cur) over(); },
  };
}
