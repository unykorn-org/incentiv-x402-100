#!/usr/bin/env node
/**
 * Owner-interactive real-money proof script for Incentiv Mainnet (eip155:24101).
 * Strictly non-custodial: reads no secrets from disk by itself; uses INCENTIV_PRIVATE_KEY
 * or an injected signer module (INCENTIV_BUYER_SIGNER_MODULE exporting getSigner()).
 *
 * Usage:
 *   node scripts/live-paid-proof.mjs [--url https://twin.unykorn.org/v1/chat/completions] [--max-usdc 0.01] [--dry-run]
 */
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { createPublicClient, encodeFunctionData, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CANONICAL_TOKENS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';
import { formatAtomic, parseDecimalToAtomic, sameAddr } from '../src/lib/math.mjs';
import { markerAddress } from '../src/lib/x402-gate.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const dryRun = args.includes('--dry-run');
const url = opt('url', 'https://twin.unykorn.org/v1/chat/completions');
const maxAtomic = parseDecimalToAtomic(opt('max-usdc', '0.01'), 6, 'max-usdc');
const bodyPayload = opt('data', '{"messages":[{"role":"user","content":"Reply with OK."}],"max_tokens":16}');

const ERC20_ABI = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const client = createPublicClient({ transport: http(INCENTIV_CHAIN.rpcUrl) });

const first = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: bodyPayload });
const firstText = await first.text();
if (first.status !== 402) {
  console.error(`Expected HTTP 402 challenge from ${url}, got ${first.status}: ${firstText}`);
  process.exitCode = 1;
} else {
const hdr = first.headers.get('payment-required');
const challenge = hdr ? JSON.parse(Buffer.from(hdr, 'base64').toString('utf8')) : JSON.parse(firstText);
const offer = (challenge.accepts || []).find((a) => a.network === INCENTIV_CHAIN.network && a.scheme === 'incentiv-eoa-tx');
if (!offer) {
  console.error(`No incentiv-eoa-tx offer on ${INCENTIV_CHAIN.network} at ${url}`);
  process.exitCode = 1;
} else if (!sameAddr(offer.asset, CANONICAL_TOKENS.USDC.address)) {
  console.error(`Asset mismatch: ${offer.asset}`);
  process.exitCode = 1;
} else {
const amountAtomic = BigInt(offer.amount);
if (amountAtomic > maxAtomic) {
  console.error(`Price ${formatAtomic(amountAtomic, 6, 6)} exceeds cap ${formatAtomic(maxAtomic, 6, 6)}`);
  process.exitCode = 2;
} else {

const validUntil = Math.floor(Date.now() / 1000) + Math.min(Number(offer.maxTimeoutSeconds || 120), 120);
const txPlan = {
  type: 'eip1559',
  chainId: INCENTIV_CHAIN.id,
  to: CANONICAL_TOKENS.USDC.address,
  value: 0n,
  gas: 120000n,
  data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [offer.payTo, amountAtomic] }),
  accessList: [{ address: markerAddress(validUntil), storageKeys: [] }]
};

if (dryRun) {
  console.log(JSON.stringify({ dryRun: true, url, payTo: offer.payTo, amountUsdc: formatAtomic(amountAtomic, 6, 6), validUntil, txPlan: { ...txPlan, value: '0', gas: '120000' } }, null, 2));
} else {

let signer;
if (process.env.INCENTIV_BUYER_SIGNER_MODULE) {
  const mod = await import(pathToFileURL(path.resolve(process.env.INCENTIV_BUYER_SIGNER_MODULE)).href);
  signer = await mod.getSigner({ maxUsdcAtomic: maxAtomic });
} else if (process.env.INCENTIV_PRIVATE_KEY && /^0x[0-9a-fA-F]{64}$/.test(process.env.INCENTIV_PRIVATE_KEY)) {
  const acct = privateKeyToAccount(process.env.INCENTIV_PRIVATE_KEY);
  signer = { address: acct.address, signTransaction: (tx) => acct.signTransaction(tx) };
} else {
  console.error('Set INCENTIV_BUYER_SIGNER_MODULE or INCENTIV_PRIVATE_KEY (or pass --dry-run).');
  process.exitCode = 2;
}

if (signer) {

const [payToBefore, nonce, gasPrice] = await Promise.all([
  client.readContract({ address: CANONICAL_TOKENS.USDC.address, abi: ERC20_ABI, functionName: 'balanceOf', args: [offer.payTo] }),
  client.getTransactionCount({ address: signer.address, blockTag: 'pending' }),
  client.getGasPrice()
]);
const tip = 1_000_000_000n;
const signedTransaction = await signer.signTransaction({ ...txPlan, nonce, maxFeePerGas: gasPrice * 2n + tip, maxPriorityFeePerGas: tip });
const paymentHdr = Buffer.from(JSON.stringify({ x402Version: 2, resource: challenge.resource || { url }, accepted: offer, payload: { signedTransaction } })).toString('base64');

const second = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'PAYMENT-SIGNATURE': paymentHdr },
  body: bodyPayload,
  signal: AbortSignal.timeout(75000)
});
const secondBody = await second.json().catch(() => null);
let payToAfter = await client.readContract({ address: CANONICAL_TOKENS.USDC.address, abi: ERC20_ABI, functionName: 'balanceOf', args: [offer.payTo] });

let postTimeoutCheck = null;
if (second.status === 504) {
  await delay(5000);
  payToAfter = await client.readContract({ address: CANONICAL_TOKENS.USDC.address, abi: ERC20_ABI, functionName: 'balanceOf', args: [offer.payTo] });
  const origin = new URL(url).origin;
  const rcp = await fetch(`${origin}/receipts?limit=5`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null);
  const matched = Array.isArray(rcp?.receipts)
    ? rcp.receipts.find((x) => x.rail === 'incentiv:usdc') || null
    : null;
  postTimeoutCheck = {
    settled_on_chain_after_delay: payToAfter > payToBefore,
    latest_incentiv_receipt: matched
  };
}

console.log(JSON.stringify({
  paid: second.status >= 200 && second.status < 300,
  http_status: second.status,
  url,
  payer: signer.address,
  payTo: offer.payTo,
  amount_usdc: formatAtomic(amountAtomic, 6, 6),
  payto_usdc_before: formatAtomic(payToBefore, 6, 6),
  payto_usdc_after: formatAtomic(payToAfter, 6, 6),
  payto_delta_usdc: formatAtomic(payToAfter - payToBefore, 6, 6),
  explorer_address_url: `${INCENTIV_CHAIN.explorerWebUrl}/address/${offer.payTo}`,
  response: secondBody,
  ...(postTimeoutCheck ? { post_timeout_check: postTimeoutCheck } : {})
}, null, 2));
if (!(second.status >= 200 && second.status < 300)) process.exitCode = 3;
} } } } }
