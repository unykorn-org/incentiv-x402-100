// The mint gate. Broadcast needs BOTH the explicit flag AND a sign-off (env MINT_SIGNOFF=kevan or a sign-off file).
import { existsSync, readFileSync } from 'node:fs';

export class BroadcastRefused extends Error {
  constructor(message) { super(message); this.name = 'BroadcastRefused'; }
}

export function assertBroadcastAllowed({ broadcast, env = process.env, signoffFile = null }) {
  if (!broadcast) throw new BroadcastRefused('dry-run only: pass --broadcast to send transactions');
  const envOk = env.MINT_SIGNOFF === 'kevan';
  let fileOk = false;
  if (signoffFile && existsSync(signoffFile)) fileOk = /\bkevan\b/i.test(readFileSync(signoffFile, 'utf8'));
  if (!envOk && !fileOk) throw new BroadcastRefused('refusing to broadcast: set MINT_SIGNOFF=kevan (or pass --signoff-file with a file that names kevan). Kevan signs off the mint, nobody else.');
  return true;
}
