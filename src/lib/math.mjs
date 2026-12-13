import { createHash } from 'node:crypto';
import net from 'node:net';
import { CANONICAL_TOKENS } from '../registry/mainnet.mjs';

export class ValidationError extends Error {
  constructor(message, detail = null) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
    this.code = 'invalid_input';
    this.detail = detail;
  }
}

export class UpstreamError extends Error {
  constructor(message, detail = null) {
    super(message);
    this.name = 'UpstreamError';
    this.status = 502;
    this.code = 'upstream_unavailable';
    this.detail = detail;
  }
}

export const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
export const HASH32_RE = /^0x[0-9a-fA-F]{64}$/;
export const HEX_RE = /^0x([0-9a-fA-F]{2})*$/;

/**
 * Parse a decimal string into integer atomic units (BigInt) without floating-point math.
 */
export function parseDecimalToAtomic(value, decimals = 6, label = 'amount') {
  const s = String(value ?? '').trim();
  const re = decimals === 0 ? /^\d+$/ : new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`);
  if (!re.test(s)) {
    throw new ValidationError(`Invalid ${label} "${s}" (expected non-negative decimal with at most ${decimals} decimal places)`);
  }
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(frac.padEnd(decimals, '0'));
}

/**
 * Parse a positive or non-negative integer string into BigInt.
 */
export function parseUint(value, label = 'value', { allowZero = false } = {}) {
  const s = String(value ?? '').trim();
  const re = allowZero ? /^(0|[1-9][0-9]*)$/ : /^[1-9][0-9]*$/;
  if (!re.test(s)) {
    throw new ValidationError(`Invalid integer ${label}: "${s}"`);
  }
  return BigInt(s);
}

/**
 * Format integer atomic units into a decimal string using BigInt only.
 */
export function formatAtomic(atomic, decimals = 6, maxFrac = decimals) {
  const n = BigInt(atomic);
  if (n < 0n) throw new ValidationError('Atomic amount cannot be negative');
  if (decimals === 0) return n.toString();
  const scale = 10n ** BigInt(decimals);
  const whole = n / scale;
  const fracFull = (n % scale).toString().padStart(decimals, '0');
  const shown = maxFrac < decimals ? fracFull.slice(0, maxFrac) : fracFull;
  return shown ? `${whole}.${shown}` : whole.toString();
}

/**
 * Integer-only proportional scaling with explicit floor rounding: floor((a * b) / denom).
 */
export function mulDiv(a, b, denom) {
  const d = BigInt(denom);
  if (d <= 0n) throw new ValidationError('Division by zero in mulDiv');
  return (BigInt(a) * BigInt(b)) / d;
}

export function sameAddr(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

export function reqAddress(obj, key, defaultVal = undefined) {
  const v = obj && obj[key] !== undefined && obj[key] !== null ? String(obj[key]).trim() : defaultVal;
  if (!v || !ADDR_RE.test(v)) {
    throw new ValidationError(`params.${key} must be a 40-hex EVM address`);
  }
  return v;
}

export function optAddress(obj, key) {
  if (!obj || obj[key] === undefined || obj[key] === null || obj[key] === '') return null;
  const v = String(obj[key]).trim();
  if (!ADDR_RE.test(v)) throw new ValidationError(`params.${key} must be a 40-hex EVM address`);
  return v;
}

export function reqHash32(obj, key) {
  const v = obj && obj[key] !== undefined ? String(obj[key]).trim() : '';
  if (!HASH32_RE.test(v)) throw new ValidationError(`params.${key} must be a 32-byte 0x hex string`);
  return v;
}

export function reqHex(obj, key) {
  const v = obj && obj[key] !== undefined ? String(obj[key]).trim() : '';
  if (!HEX_RE.test(v)) throw new ValidationError(`params.${key} must be an even-length 0x hex string`);
  return v;
}

export function reqString(obj, key, { min = 1, max = 500, defaultVal = undefined } = {}) {
  const raw = obj && obj[key] !== undefined && obj[key] !== null ? obj[key] : defaultVal;
  if (typeof raw !== 'string') throw new ValidationError(`params.${key} must be a string`);
  const s = raw.trim();
  if (s.length < min || s.length > max) {
    throw new ValidationError(`params.${key} length must be between ${min} and ${max}`);
  }
  return s;
}

export function optInt(obj, key, min, max, defaultVal) {
  if (!obj || obj[key] === undefined || obj[key] === null || obj[key] === '') return defaultVal;
  const n = Number(obj[key]);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ValidationError(`params.${key} must be an integer between ${min} and ${max}`);
  }
  return n;
}

export function resolveKnownTokenInput(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new ValidationError('token is required');
  const upper = raw.toUpperCase();
  if (CANONICAL_TOKENS[upper]) return CANONICAL_TOKENS[upper];
  if (ADDR_RE.test(raw)) {
    const found = Object.values(CANONICAL_TOKENS).find((t) => sameAddr(t.address, raw));
    if (found) return found;
    return { symbol: null, address: raw, decimals: null, native: false };
  }
  throw new ValidationError(`Unknown token "${raw}" (expected symbol like USDC, USDT, WETH, WBTC, SOL, WCENT, MEME, or 0x address)`);
}

function isBlockedHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIP(h)) {
    if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
    const parts = h.split('.').map(Number);
    if (parts.length === 4) {
      const [a, b] = parts;
      if (a === 10 || a === 127 || a === 0) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
    }
  }
  return false;
}

/**
 * SSRF-guarded HTTPS URL validator for outbound inspection endpoints.
 */
export function reqSafeHttpsUrl(obj, key) {
  const raw = reqString(obj, key, { min: 10, max: 500 });
  let u;
  try { u = new URL(raw); } catch { throw new ValidationError(`params.${key} is not a valid URL`); }
  if (u.protocol !== 'https:') throw new ValidationError(`params.${key} must use https://`);
  if (u.username || u.password) throw new ValidationError(`params.${key} must not contain credentials`);
  if (isBlockedHost(u.hostname)) throw new ValidationError(`params.${key} targets a blocked/private host`);
  return u.toString();
}

export function toJsonSafe(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toJsonSafe(v);
    }
    return out;
  }
  return value;
}

export function sha256Evidence(obj) {
  const safe = toJsonSafe(obj);
  return 'sha256:' + createHash('sha256').update(JSON.stringify(safe)).digest('hex');
}
