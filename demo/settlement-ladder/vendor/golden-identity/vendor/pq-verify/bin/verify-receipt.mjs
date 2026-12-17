#!/usr/bin/env node
// Offline check of a post-quantum x402 receipt, for a buyer. Reads two local files, makes no network call.
//
//   node bin/verify-receipt.mjs <paid-body.json> \
//     --expect payer=0x..,payee=0x..,amount=5000000,asset=0x..,network=eip155:8453,requestId=0x.. \
//     --facilitator-keys <pinned-public-keys.json> [--max-age <seconds>] [--now <ISO time>] [--json]
//
// <paid-body.json>  the paid response body exactly as received (the receipt is its `receipt_pq` member)
// --expect          every fact of YOUR payment: payer, payee, amount (atomic units), asset, network, requestId
//                   (the EIP-3009 nonce, or the invoice id for fth-x402/2.0); optionally resource, settlementTx,
//                   scheme, protocol, receiptId
// --facilitator-keys  the facilitator's two public keys, pinned by you: {"ed25519_hex": .., "mldsa87_hex": ..}
// --max-age         refuse a receipt older than this many seconds (default: no age limit)
// --now             the time to check against (default: this machine's clock)
// --json            print the verdict as one JSON object
//
// Exit codes: 0 PASS, 1 FAIL, 2 usage error. Settlement is always listed as UNCHECKED: this tool reads no chain.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { dna } from '../src/index.mjs';
import { missingExpect, parseExpect, parseKeys, verdictLines, verdictView } from '../src/offline.mjs';
import { createVerifier } from '../src/verify-core.mjs';

const USAGE =
  'usage: verify-receipt <paid-body.json> --expect payer=..,payee=..,amount=..,asset=..,network=..,requestId=.. ' +
  '--facilitator-keys <keys.json> [--max-age <seconds>] [--now <ISO time>] [--json]';

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { json: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--expect') opts.expect = value();
    else if (a === '--facilitator-keys') opts.keys = value();
    else if (a === '--max-age') opts.maxAge = value();
    else if (a === '--now') opts.now = value();
    else if (a === '--json') opts.json = true;
    else if (a === '-h' || a === '--help') throw new UsageError('');
    else if (a.startsWith('--')) throw new UsageError(`unknown option: ${a}`);
    else positional.push(a);
  }
  if (positional.length !== 1) throw new UsageError('one paid body file is needed');
  opts.body = positional[0];
  if (opts.expect === undefined) throw new UsageError('--expect is required');
  if (opts.keys === undefined) throw new UsageError('--facilitator-keys is required');
  return opts;
}

function readText(path) {
  try {
    return readFileSync(resolve(path), 'utf8');
  } catch (e) {
    throw new UsageError(`cannot read ${path}: ${e.code ?? e.message}`);
  }
}

/** Run the tool. `io`: `{ stdout(text), stderr(text), now() }`. Resolves to the exit code. */
export async function main(argv, io = {}) {
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  let opts;
  let policy;
  let bodyText;
  try {
    opts = parseArgs(argv);
    let expect;
    try {
      expect = parseExpect(opts.expect);
    } catch (e) {
      throw new UsageError(`--expect: ${e.message}`);
    }
    const missing = missingExpect(expect);
    if (missing.length > 0) throw new UsageError(`missing expectations: ${missing.join(', ')} (a receipt proves a specific payment or nothing)`);
    let facilitatorKeys;
    try {
      facilitatorKeys = parseKeys(readText(opts.keys));
    } catch (e) {
      throw e instanceof UsageError ? e : new UsageError(e.message);
    }
    bodyText = readText(opts.body);
    let now = io.now ? io.now() : Date.now();
    if (opts.now !== undefined) {
      now = Date.parse(opts.now);
      if (!Number.isFinite(now)) throw new UsageError('--now must be an ISO time, for example 2026-12-04T12:00:00Z');
    }
    policy = { facilitatorKeys, expect, now, allowUnchecked: ['settlement'] };
    if (opts.maxAge !== undefined) {
      if (!/^[0-9]+$/.test(opts.maxAge)) throw new UsageError('--max-age must be a whole number of seconds');
      policy.maxAgeSeconds = Number(opts.maxAge);
    }
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    stderr((e.message ? `verify-receipt: ${e.message}\n` : '') + USAGE + '\n');
    return 2;
  }

  // Verify-only: this tool contains no signing code.
  const view = verdictView(await createVerifier(dna).verifyPaidText(bodyText, policy));
  if (opts.json) stdout(JSON.stringify(view, null, 2) + '\n');
  else stdout(verdictLines(view).join('\n') + '\n');
  return view.result === 'PASS' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`verify-receipt: ${e.message}\n`);
      process.exit(2);
    },
  );
}
