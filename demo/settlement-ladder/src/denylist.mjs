// Deny-list of Vault/ERC-8004 owner addresses isolated from merchant payTo settlement, read from the golden template's
// own generator (DENIED_OWNERS in vendor/golden-identity/src/birth.js, FTHTrading/unykorn-8004-quantum-identity).
// Nothing may be sent to these as merchant payTo; ladder rungs paying to them are BLOCKED and never fired.
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../vendor/golden-identity/src/birth.js', import.meta.url), 'utf8');
const m = src.match(/DENIED_OWNERS\s*=\s*\[([^\]]*)\]/);
if (!m) throw new Error('deny-list not found in template birth.js');
export const DENIED = new Set([...m[1].matchAll(/0x[0-9a-fA-F]{40}/g)].map((x) => x[0].toLowerCase()));
export const DENY_SOURCE = 'FTHTrading/unykorn-8004-quantum-identity src/birth.js DENIED_OWNERS (+ docs/WALLETS.md)';
export const isDenied = (a) => typeof a === 'string' && DENIED.has(a.toLowerCase());
