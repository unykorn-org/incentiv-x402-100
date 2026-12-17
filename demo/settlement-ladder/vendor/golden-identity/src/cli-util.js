import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const BOOL = new Set(['broadcast', 'no-wallet', 'offline', 'allow-classical-entropy', 'stamp-now', 'help', 'json']);
export function parseArgs(argv) {
  const cmd = argv[0]; const flags = {}; const rest = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { rest.push(a); continue; }
    const k = a.slice(2);
    if (BOOL.has(k)) flags[k] = true;
    else { if (i + 1 >= argv.length) throw new Error('--' + k + ' needs a value'); flags[k] = argv[++i]; }
  }
  return { cmd, flags, rest };
}
export const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
/** Expand ~ and $HOME in a path from a config file. */
export const expandPath = (p) => (p ? p.replace(/^~(?=$|[\\/])/, homedir()).replace(/\$HOME|%USERPROFILE%/g, homedir()) : p);
