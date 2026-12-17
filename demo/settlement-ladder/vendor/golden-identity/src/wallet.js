// Fresh owner wallets. Keys are written to a file with mode 0600 in a directory with mode 0700, OUTSIDE the repo,
// and are never printed or logged: functions return the address only.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve, sep } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

export const defaultKeyDir = () => process.env.PQ_IDENTITY_KEY_DIR || join(homedir(), 'secure', 'pq-identity');
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

export function assertOutsideRepo(dir) {
  const d = resolve(dir);
  if (d === REPO_ROOT || d.startsWith(REPO_ROOT + sep)) throw new Error('refusing to write keys inside the repository: ' + d);
}

/** Create a fresh wallet; returns { address, file }. Never returns or prints the key. */
export function createOwnerWallet(slug, dir = defaultKeyDir()) {
  assertOutsideRepo(dir);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error('slug must be lowercase letters, digits and dashes');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* Windows */ }
  const file = join(dir, slug + '.key');
  if (existsSync(file)) throw new Error('a key file already exists for ' + slug + '; refusing to overwrite (fresh wallet per agent)');
  const key = generatePrivateKey();
  writeFileSync(file, key + '\n', { mode: 0o600, flag: 'wx' });
  try { chmodSync(file, 0o600); } catch { /* Windows */ }
  return { address: privateKeyToAccount(key).address, file };
}

/** Load an existing owner key (for broadcast). The key stays inside the returned account object. */
export function loadOwnerAccount(file) {
  assertOutsideRepo(file);
  const k = readFileSync(file, 'utf8').trim();
  return privateKeyToAccount(k.startsWith('0x') ? k : '0x' + k);
}
