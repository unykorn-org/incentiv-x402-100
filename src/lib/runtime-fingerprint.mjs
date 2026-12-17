/**
 * Deterministic runtime build SHA and LF-normalized code fingerprint for `/health` and `/status.json`.
 * Mirrors the Core Rail (`twin.unykorn.org` / `rail-v2.unykorn.org`) verification contract so operators
 * and automated preflights can prove byte-for-byte parity between GitHub `main` and live hosts.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_DIR = path.resolve(SRC_DIR, '..');

export const CORE_RUNTIME_FILES = Object.freeze([
  'src/server.mjs',
  'src/catalog.mjs',
  'src/lib/x402-gate.mjs',
  'src/lib/receipts.mjs',
  'src/lib/pq-receipts.mjs',
  'src/lib/bazaar.mjs',
  'src/lib/erc8004.mjs'
]);

export function readBuildSha(rootDir = ROOT_DIR) {
  const stampFile = path.join(rootDir, '.build-sha');
  try {
    if (fs.existsSync(stampFile)) {
      const s = fs.readFileSync(stampFile, 'utf8').trim();
      if (/^[0-9a-f]{7,40}$/i.test(s)) return s.slice(0, 7).toLowerCase();
    }
  } catch { /* ignore */ }
  try {
    const out = execFileSync('git', ['-C', rootDir, 'rev-parse', '--short=7', 'HEAD'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (/^[0-9a-f]{7,40}$/i.test(out)) return out.toLowerCase();
  } catch { /* non-git deployed directory */ }
  return process.env.BUILD_SHA ? String(process.env.BUILD_SHA).slice(0, 7).toLowerCase() : 'unknown';
}

export function computeCodeFingerprint(rootDir = ROOT_DIR) {
  const files = {};
  const overall = crypto.createHash('sha256');
  for (const rel of CORE_RUNTIME_FILES) {
    const abs = path.join(rootDir, rel);
    try {
      const normalized = fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
      const digest = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
      files[rel] = digest.slice(0, 12);
      overall.update(`${rel}:${digest}\n`, 'utf8');
    } catch {
      files[rel] = 'missing';
      overall.update(`${rel}:missing\n`, 'utf8');
    }
  }
  return {
    sha256: overall.digest('hex').slice(0, 16),
    files
  };
}
