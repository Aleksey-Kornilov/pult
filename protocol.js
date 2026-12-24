// Общий для страницы и мака шифр. Без библиотек: только WebCrypto.
// Общий секрет выводится из пары ключей ECDH P-256, у каждого направления свой ключ AES-GCM.
// Собрать верный конверт может только владелец одного из двух закрытых ключей.
const enc = new TextEncoder(), dec = new TextDecoder();
const subtle = globalThis.crypto.subtle;
const EC = { name: 'ECDH', namedCurve: 'P-256' };
export const MAX_SKEW_MS = 120_000;

export function b64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function unb64(s) {
  return Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
}
export const randomId = (n = 16) => b64(crypto.getRandomValues(new Uint8Array(n)));
export const newKeys = (extractable) => subtle.generateKey(EC, extractable, ['deriveBits']);
export const pubOut = async (key) => b64(await subtle.exportKey('raw', key));
export const pubIn = (s) => subtle.importKey('raw', unb64(s), EC, true, []);

// Код связки: адрес почтальона, канал, открытый ключ мака, одноразовый секрет
export const makeCode = (c) => ['pult1', c.relay, c.channel, c.macPub, c.secret].join('|');
export function readCode(s) {
  const m = /^pult1\|(wss:\/\/[\w.-]+|ws:\/\/127\.0\.0\.1:\d+)\|([\w-]{22})\|([\w-]{87})\|([\w-]{22})$/.exec(s.trim());
  return m && { relay: m[1], channel: m[2], macPub: m[3], secret: m[4] };
}

export async function pairMac(secret, channel, phonePub, macPub) {
  const k = await subtle.importKey('raw', unb64(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await subtle.sign('HMAC', k, enc.encode(`pult-pair-1|${channel}|${phonePub}|${macPub}`)));
}

// role: 'phone' | 'mac'. counters: { load(): {out,in}, save({out,in}) } — переживают перезапуск.
export async function openBox({ role, priv, peerPub, channel, counters, now = Date.now }) {
  const bits = await subtle.deriveBits({ name: 'ECDH', public: await pubIn(peerPub) }, priv, 256);
  const root = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const key = (dir, use) => subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(channel), info: enc.encode(`pult-1|${dir}`) },
    root, { name: 'AES-GCM', length: 256 }, false, [use]);
  const outDir = role === 'phone' ? 'phone>mac' : 'mac>phone';
  const inDir = role === 'phone' ? 'mac>phone' : 'phone>mac';
  const outKey = await key(outDir, 'encrypt'), inKey = await key(inDir, 'decrypt');
  const c = { out: 0, in: 0, ...(await counters.load()) };
  return {
    // bytes — кусок файла: идёт после JSON через нулевой байт (в JSON его не бывает), без лишнего base64
    async seal(body, bytes) {
      const n = c.out = Math.max(c.out + 1, now());
      await counters.save({ ...c });
      const iv = crypto.getRandomValues(new Uint8Array(12));
      let plain = enc.encode(JSON.stringify({ n, ts: now(), body }));
      if (bytes) { const all = new Uint8Array(plain.length + 1 + bytes.length); all.set(plain); all.set(bytes, plain.length + 1); plain = all; }
      const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(outDir) }, outKey, plain);
      return JSON.stringify({ v: 1, iv: b64(iv), ct: b64(ct) });
    },
    // Бросает Error с кодом: bad_envelope | stale | replay
    async open(frame) {
      let m, bytes;
      try {
        const f = typeof frame === 'string' ? JSON.parse(frame) : frame;
        const plain = new Uint8Array(await subtle.decrypt(
          { name: 'AES-GCM', iv: unb64(f.iv), additionalData: enc.encode(inDir) }, inKey, unb64(f.ct)));
        const cut = plain.indexOf(0);
        if (cut >= 0) bytes = plain.subarray(cut + 1);
        m = JSON.parse(dec.decode(cut < 0 ? plain : plain.subarray(0, cut)));
      } catch { throw new Error('bad_envelope'); }
      if (!Number.isSafeInteger(m.n) || !Number.isFinite(m.ts)) throw new Error('bad_envelope');
      if (Math.abs(now() - m.ts) > MAX_SKEW_MS) throw new Error('stale');
      if (m.n <= c.in) throw new Error('replay');
      c.in = m.n;
      await counters.save({ ...c });
      return bytes ? { ...m.body, bytes } : m.body;
    },
  };
}
