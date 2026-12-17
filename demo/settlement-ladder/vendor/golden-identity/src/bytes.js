// Small byte helpers (no Buffer, runs the same on Linux, ARM and Windows).
const enc = new TextEncoder();
export const utf8 = (s) => enc.encode(s);
export const toHex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
export function fromHex(h) {
  const s = h.startsWith('0x') ? h.slice(2) : h;
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw new Error('bad hex');
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export function u64be(n) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n));
  return out;
}
export const leftPad32 = (b) => concat(new Uint8Array(32 - b.length), b);
export const bytesToBase64 = (u) => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
export const base64ToBytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
