// IBM Quantum backend. The ONLY provider tagged quantum=true.
// Dropping in the key needs one thing: set IBM_QUANTUM_TOKEN in the environment. Nothing else changes.
// With no key it throws EntropyUnavailableError and never fabricates data.
// STATUS: the Python runner (py/ibm_draw.py) is written against qiskit-ibm-runtime but has NOT been run against live
// hardware (no key was available when this was written). CI uses an injected mock runner.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EntropyUnavailableError } from './errors.js';
import { fromHex, toHex } from '../bytes.js';
import { sha256 } from '../hash.js';
import { validateWithCommand } from './validator.js';

const RUNNER = fileURLToPath(new URL('../../py/ibm_draw.py', import.meta.url));

function defaultRunner(bits, env) {
  return new Promise((resolve, reject) => {
    const py = env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const child = spawn(py, [RUNNER, '--bits', String(bits)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => reject(new EntropyUnavailableError('ibm', 'cannot start python runner: ' + e.message)));
    child.on('close', (code) => {
      if (code !== 0) return reject(new EntropyUnavailableError('ibm', 'IBM runner failed (exit ' + code + '): ' + err.trim().split('\n').slice(-3).join(' | ')));
      try { resolve(JSON.parse(out)); } catch { reject(new EntropyUnavailableError('ibm', 'IBM runner returned non-JSON output')); }
    });
  });
}

/** @param {{ env?: Record<string,string|undefined>, runner?: Function, validator?: Function }} [opts] */
export function createIbmProvider({ env = process.env, runner = defaultRunner, validator } = {}) {
  return {
    id: 'ibm',
    quantum: true,
    async draw({ bits }) {
      const token = env.IBM_QUANTUM_TOKEN;
      if (!token || !token.trim()) {
        throw new EntropyUnavailableError('ibm', 'IBM_QUANTUM_TOKEN is not set. The IBM quantum entropy backend needs that environment variable (an IBM Quantum Platform API key). Set it and run again; nothing else needs to change.');
      }
      const r = await runner(bits, env);
      const bytes = fromHex(r.bytesHex);
      if (bytes.length * 8 < bits) throw new EntropyUnavailableError('ibm', 'IBM runner returned fewer bits than requested (' + bytes.length * 8 + ' of ' + bits + ')');
      return {
        bytes,
        provenance: { provider: 'ibm', quantum: true, backend: r.backend, jobIds: r.jobIds, shots: r.shots, qubits: r.qubits, collectedAt: r.collectedAt },
        evidence: { rawSha256: toHex(sha256(bytes)), bits: bytes.length * 8, jobIds: r.jobIds },
      };
    },
    validate: validator ?? ((draw) => validateWithCommand(draw, { env })),
  };
}
