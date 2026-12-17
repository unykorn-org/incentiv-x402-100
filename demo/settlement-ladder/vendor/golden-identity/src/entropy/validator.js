// Statistical validation hook. The existing validator is FTHTrading/quantum scripts/quantum/entropy_validator.py
// (kept in that private repo). This hook runs whatever command you configure and records its output as-is.
//   ENTROPY_VALIDATOR_CMD     command template, {file} is replaced by the path of the raw batch
//                             e.g.  python3 py/validate_shim.py {file}
//   ENTROPY_VALIDATOR_COMMIT  the commit SHA (or path@sha) of the validator copy that is being run; recorded in the leaf
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from '../hash.js';
import { toHex } from '../bytes.js';
import { EntropyUnavailableError } from './errors.js';

export async function validateWithCommand(draw, { env = process.env } = {}) {
  const cmd = env.ENTROPY_VALIDATOR_CMD;
  const commit = env.ENTROPY_VALIDATOR_COMMIT;
  if (!cmd || !commit) throw new EntropyUnavailableError('validator', 'a quantum draw must be validated before it is bound: set ENTROPY_VALIDATOR_CMD (command with {file}) and ENTROPY_VALIDATOR_COMMIT (SHA of the entropy_validator.py copy being run)');
  const dir = mkdtempSync(join(tmpdir(), 'g402-ent-'));
  const file = join(dir, 'batch.bin');
  writeFileSync(file, draw.bytes);
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(cmd.split('{file}').join(JSON.stringify(file)), { shell: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', (d) => (stdout += d)); child.stderr.on('data', (d) => (stderr += d));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
    const text = out.stdout.slice(0, 65536);
    return { name: 'entropy_validator', commit, exitCode: out.code, passed: out.code === 0, bits: draw.bytes.length * 8, outputSha256: toHex(sha256(new TextEncoder().encode(text))), output: text };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
