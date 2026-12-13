#!/usr/bin/env node
/**
 * Non-custodial Incentiv Bazaar registration & dry-run verifier.
 *
 * Signs EIP-712 `Listing` proofs with the merchant (`payTo`) signer offline/in-process
 * (zero merchant private keys placed on web hosts) and pairs each route with spec-compliant
 * x402 `bazaar` discovery metadata so `https://x402.incentiv.io/settle` catalogs the routes.
 *
 * Usage:
 *   node scripts/bazaar-register.mjs --origin https://incentiv.genesis402.com --preset incentiv-100-part1 --dry-run
 *   node scripts/bazaar-register.mjs --origin https://twin.unykorn.org --preset twin-flagship --dry-run
 *   node scripts/bazaar-register.mjs --origin https://incentiv.genesis402.com --preset incentiv-100-part1 --live --max-total-usdc 0.10
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPublicClient, encodeFunctionData, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ENDPOINTS, BY_PATH } from '../src/catalog.mjs';
import { CANONICAL_TOKENS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';
import { ADDR_RE, formatAtomic, parseDecimalToAtomic, sameAddr } from '../src/lib/math.mjs';
import { markerAddress } from '../src/lib/x402-gate.mjs';
import {
  BAZAAR_LIMITS,
  MERCHANT_LISTING_EXTENSION,
  buildBazaarExtension,
  buildListingTypedData,
  sanitizeBazaarDescription,
  sanitizeBazaarTags,
  sanitizeServiceName,
  signMerchantListingProof
} from '../src/lib/bazaar.mjs';

const TWIN_FLAGSHIP_PRESET = [
  {
    id: 'llm-chat-completions',
    method: 'POST',
    path: '/v1/chat/completions',
    title: 'Genesis402 LLM Chat Completions',
    description: 'OpenAI-compatible chat completion powered by local GPU inference with signed Ed25519 receipt.',
    tags: ['llm', 'inference', 'chat', 'ai', 'genesis402'],
    serviceName: 'Genesis402',
    inputSchema: {
      type: 'object',
      properties: {
        messages: { type: 'array', items: { type: 'object' } },
        max_tokens: { type: 'integer', minimum: 1, maximum: 1024 }
      },
      required: ['messages']
    },
    exampleInput: { messages: [{ role: 'user', content: 'Reply with OK.' }], max_tokens: 16 },
    exampleOutput: { id: 'chatcmpl-g402', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'OK.' } }] }
  },
  {
    id: 'check-address',
    method: 'POST',
    path: '/check/address',
    title: 'Pre-Flight Address Sanctions & Contract Check',
    description: 'Pass/review/block screening for an EVM or Solana address against OFAC SDN, EU/UK lists, ScamSniffer, and on-chain bytecode.',
    tags: ['compliance', 'sanctions', 'ofac', 'security', 'screening'],
    serviceName: 'Genesis402',
    inputSchema: {
      type: 'object',
      properties: {
        value: { type: 'string' },
        chain: { type: 'string' }
      },
      required: ['value']
    },
    exampleInput: { value: CANONICAL_TOKENS.USDC.address, chain: 'base' },
    exampleOutput: { verdict: 'pass', address: CANONICAL_TOKENS.USDC.address }
  },
  {
    id: 'prove-hash',
    method: 'POST',
    path: '/prove',
    title: 'Signed Timestamped Existence Proof',
    description: 'Produces an Ed25519-signed, hash-chained existence receipt for text or a precomputed SHA-256 digest.',
    tags: ['proof', 'attestation', 'ed25519', 'timestamp', 'audit'],
    serviceName: 'Genesis402',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        sha256: { type: 'string' }
      }
    },
    exampleInput: { text: 'Genesis402 Incentiv Bazaar verification receipt' },
    exampleOutput: { receipt_id: 'g402-proof', signed: true }
  }
];

const ERC20_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address,uint256) returns (bool)'
]);

function parseCli(argv) {
  const opt = (k, d) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
  };
  const origin = String(opt('origin', 'https://incentiv.genesis402.com')).replace(/\/+$/, '');
  const preset = opt('preset', '');
  const routesCsv = opt('routes', '');
  const scheme = opt('scheme', 'incentiv-eoa-tx');
  const live = argv.includes('--live');
  const dryRun = argv.includes('--dry-run') || !live;
  const maxTotalUsdc = opt('max-total-usdc', '0.10');
  const expectedPayTo = opt('payto', '');
  return { origin, preset, routesCsv, scheme, live, dryRun, maxTotalUsdc, expectedPayTo };
}

function selectRoutes({ preset, routesCsv }) {
  if (routesCsv) {
    return routesCsv.split(',').map((r) => r.trim()).filter(Boolean).map((p) => {
      const pathNorm = p.startsWith('/') ? p : `/${p}`;
      const ep = BY_PATH.get(pathNorm) || TWIN_FLAGSHIP_PRESET.find((t) => t.path === pathNorm);
      return ep || {
        id: pathNorm.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, ''),
        method: 'POST',
        path: pathNorm,
        title: pathNorm,
        description: `Paid x402 API endpoint ${pathNorm}`,
        tags: ['x402', 'incentiv'],
        serviceName: 'Genesis402',
        inputSchema: { type: 'object', properties: {} },
        exampleInput: {},
        exampleOutput: { ok: true }
      };
    });
  }
  if (preset === 'twin-flagship') return TWIN_FLAGSHIP_PRESET;
  if (preset === 'incentiv-100-part1') return ENDPOINTS.slice(0, 50);
  if (preset === 'incentiv-100-part2') return ENDPOINTS.slice(50, 100);
  return ENDPOINTS.slice(0, 10);
}

async function checkWellKnownOrigin(origin, expectedPayTo) {
  const url = `${origin}/.well-known/x402-incentiv`;
  const r = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10000) });
  if (r.status !== 200) {
    return { ok: false, url, status: r.status, reason: `Expected HTTP 200 without redirects, got ${r.status}` };
  }
  const ct = String(r.headers.get('content-type') || '');
  if (!ct.toLowerCase().includes('application/json')) {
    return { ok: false, url, status: r.status, reason: `Expected application/json content-type, got ${ct}` };
  }
  const json = await r.json().catch(() => null);
  if (!json || json.network !== INCENTIV_CHAIN.network || !Array.isArray(json.payTo) || json.payTo.length === 0) {
    return { ok: false, url, status: r.status, reason: 'Invalid /.well-known/x402-incentiv payload' };
  }
  if (expectedPayTo && !json.payTo.some((a) => sameAddr(a, expectedPayTo))) {
    return { ok: false, url, status: r.status, reason: `payTo ${expectedPayTo} missing from /.well-known/x402-incentiv` };
  }
  return { ok: true, url, payTo: json.payTo };
}

async function probeChallenge(origin, route, scheme) {
  const url = `${origin}${route.path}`;
  const reqInit = route.method === 'GET'
    ? { method: 'GET', signal: AbortSignal.timeout(15000) }
    : { method: route.method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(route.exampleInput || {}), signal: AbortSignal.timeout(15000) };
  const res = await fetch(url, reqInit);
  const text = await res.text();
  if (res.status !== 402) {
    return { ok: false, url, status: res.status, reason: `Expected HTTP 402, got ${res.status}: ${text.slice(0, 160)}` };
  }
  const hdr = res.headers.get('payment-required');
  const challenge = hdr ? JSON.parse(Buffer.from(hdr, 'base64').toString('utf8')) : JSON.parse(text);
  const offer = (challenge.accepts || []).find((a) => a.network === INCENTIV_CHAIN.network && a.scheme === scheme);
  if (!offer) {
    return { ok: false, url, status: 402, reason: `No ${scheme} offer on ${INCENTIV_CHAIN.network}` };
  }
  if (!sameAddr(offer.asset, CANONICAL_TOKENS.USDC.address)) {
    return { ok: false, url, status: 402, reason: `Unexpected asset ${offer.asset}` };
  }
  const bazaar = challenge.extensions?.bazaar || buildBazaarExtension(route);
  const resource = {
    url: challenge.resource?.url || url,
    description: sanitizeBazaarDescription(challenge.resource?.description || route.description) || route.title,
    mimeType: challenge.resource?.mimeType || 'application/json',
    serviceName: sanitizeServiceName(challenge.resource?.serviceName || route.serviceName || 'Incentiv x402 Suite'),
    ...(sanitizeBazaarTags(challenge.resource?.tags || route.tags) ? { tags: sanitizeBazaarTags(challenge.resource?.tags || route.tags) } : {})
  };
  const listingCheck = buildListingTypedData({
    resource: resource.url,
    method: route.method || 'POST',
    description: resource.description,
    mimeType: resource.mimeType,
    serviceName: resource.serviceName,
    tags: resource.tags,
    requirement: offer,
    bazaar,
    expiresAt: Math.floor(Date.now() / 1000) + 240
  });
  return { ok: true, url, route, challenge, offer, bazaar, resource, listingCheck };
}

async function loadBuyerSigner(maxPerCallAtomic) {
  if (process.env.INCENTIV_BUYER_SIGNER_MODULE) {
    const mod = await import(pathToFileURL(path.resolve(process.env.INCENTIV_BUYER_SIGNER_MODULE)).href);
    return mod.getSigner({ maxUsdcAtomic: maxPerCallAtomic });
  }
  if (process.env.INCENTIV_PRIVATE_KEY && /^0x[0-9a-fA-F]{64}$/.test(process.env.INCENTIV_PRIVATE_KEY)) {
    const acct = privateKeyToAccount(process.env.INCENTIV_PRIVATE_KEY);
    return { address: acct.address, signTransaction: (tx) => acct.signTransaction(tx) };
  }
  throw new Error('Set INCENTIV_BUYER_SIGNER_MODULE or INCENTIV_PRIVATE_KEY for --live mode.');
}

async function loadMerchantSigner(expectedPayTo) {
  if (process.env.INCENTIV_MERCHANT_SIGNER_MODULE) {
    const mod = await import(pathToFileURL(path.resolve(process.env.INCENTIV_MERCHANT_SIGNER_MODULE)).href);
    const fn = mod.getMerchantSigner || mod.getSigner;
    if (typeof fn !== 'function') throw new Error('INCENTIV_MERCHANT_SIGNER_MODULE must export getMerchantSigner()');
    return fn({ payTo: expectedPayTo });
  }
  if (process.env.INCENTIV_MERCHANT_PRIVATE_KEY && /^0x[0-9a-fA-F]{64}$/.test(process.env.INCENTIV_MERCHANT_PRIVATE_KEY)) {
    const acct = privateKeyToAccount(process.env.INCENTIV_MERCHANT_PRIVATE_KEY);
    return { address: acct.address, signTypedData: (td) => acct.signTypedData(td) };
  }
  throw new Error('Set INCENTIV_MERCHANT_SIGNER_MODULE or INCENTIV_MERCHANT_PRIVATE_KEY for --live Bazaar listing signatures.');
}

async function main() {
  const cfg = parseCli(process.argv.slice(2));
  const maxTotalAtomic = parseDecimalToAtomic(cfg.maxTotalUsdc, 6, 'max-total-usdc');
  const routes = selectRoutes(cfg);
  if (routes.length === 0) throw new Error('No routes selected');
  if (routes.length > BAZAAR_LIMITS.maxEntriesPerDomain) {
    throw new Error(`Selected ${routes.length} routes, exceeding Incentiv Bazaar per-domain cap of ${BAZAAR_LIMITS.maxEntriesPerDomain}`);
  }

  const originCheck = await checkWellKnownOrigin(cfg.origin, cfg.expectedPayTo);
  const probes = [];
  for (const route of routes) {
    probes.push(await probeChallenge(cfg.origin, route, cfg.scheme));
  }

  const validProbes = probes.filter((p) => p.ok);
  const failedProbes = probes.filter((p) => !p.ok);
  const totalAtomic = validProbes.reduce((acc, p) => acc + BigInt(p.offer.amount), 0n);

  if (cfg.dryRun) {
    console.log(JSON.stringify({
      mode: 'dry-run',
      origin: cfg.origin,
      scheme: cfg.scheme,
      well_known_x402_incentiv: originCheck,
      selected_count: routes.length,
      valid_402_count: validProbes.length,
      failed_count: failedProbes.length,
      total_usdc: formatAtomic(totalAtomic, 6, 6),
      total_atomic: totalAtomic.toString(),
      max_total_usdc: formatAtomic(maxTotalAtomic, 6, 6),
      within_cap: totalAtomic <= maxTotalAtomic,
      ready_for_live_bazaar: originCheck.ok && failedProbes.length === 0 && totalAtomic <= maxTotalAtomic,
      sample_listings: validProbes.slice(0, 3).map((p) => ({
        url: p.url,
        payTo: p.offer.payTo,
        amount_usdc: formatAtomic(BigInt(p.offer.amount), 6, 6),
        detailsHash: p.listingCheck.detailsHash,
        digest: p.listingCheck.digest
      })),
      failures: failedProbes
    }, null, 2));
    if (!originCheck.ok || failedProbes.length > 0) process.exitCode = 1;
    return;
  }

  if (!originCheck.ok) {
    console.error(`Refusing --live: ${originCheck.url} failed (${originCheck.reason}).`);
    process.exitCode = 1;
    return;
  }
  if (failedProbes.length > 0) {
    console.error(`Refusing --live: ${failedProbes.length} route(s) failed 402 probe.`);
    console.error(JSON.stringify(failedProbes, null, 2));
    process.exitCode = 1;
    return;
  }
  if (totalAtomic > maxTotalAtomic) {
    console.error(`Refusing --live: total cost ${formatAtomic(totalAtomic, 6, 6)} USDC exceeds cap ${formatAtomic(maxTotalAtomic, 6, 6)} USDC.`);
    process.exitCode = 2;
    return;
  }
  if (cfg.scheme !== 'incentiv-eoa-tx') {
    console.error('bazaar-register.mjs --live currently constructs incentiv-eoa-tx payment proofs; pass --scheme incentiv-eoa-tx.');
    process.exitCode = 2;
    return;
  }

  const uniquePayTos = [...new Set(validProbes.map((p) => p.offer.payTo.toLowerCase()))];
  if (uniquePayTos.length !== 1) {
    console.error(`Expected a single merchant payTo across batch, got: ${uniquePayTos.join(', ')}`);
    process.exitCode = 2;
    return;
  }
  const merchantPayTo = validProbes[0].offer.payTo;
  const maxSingleAtomic = validProbes.reduce((m, p) => (BigInt(p.offer.amount) > m ? BigInt(p.offer.amount) : m), 0n);

  const buyerSigner = await loadBuyerSigner(maxSingleAtomic);
  const merchantSigner = await loadMerchantSigner(merchantPayTo);
  if (!sameAddr(merchantSigner.address, merchantPayTo)) {
    console.error(`Merchant signer address ${merchantSigner.address} does not match payTo ${merchantPayTo}`);
    process.exitCode = 2;
    return;
  }

  const client = createPublicClient({ transport: http(INCENTIV_CHAIN.rpcUrl) });
  let nonce = await client.getTransactionCount({ address: buyerSigner.address, blockTag: 'pending' });
  const gasPrice = await client.getGasPrice();
  const tip = 1_000_000_000n;
  const maxFeePerGas = gasPrice * 2n + tip;

  const results = [];
  for (const p of validProbes) {
    const amountAtomic = BigInt(p.offer.amount);
    const validUntil = Math.floor(Date.now() / 1000) + Math.min(Number(p.offer.maxTimeoutSeconds || 120), 120);
    const listingExpiresAt = Math.floor(Date.now() / 1000) + 240;

    const signedTransaction = await buyerSigner.signTransaction({
      type: 'eip1559',
      chainId: INCENTIV_CHAIN.id,
      to: CANONICAL_TOKENS.USDC.address,
      value: 0n,
      nonce: nonce++,
      gas: 120000n,
      maxFeePerGas,
      maxPriorityFeePerGas: tip,
      data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [merchantPayTo, amountAtomic] }),
      accessList: [{ address: markerAddress(validUntil), storageKeys: [] }]
    });

    const proof = await signMerchantListingProof({
      resource: p.resource.url,
      method: p.route.method || 'POST',
      description: p.resource.description,
      mimeType: p.resource.mimeType,
      serviceName: p.resource.serviceName,
      tags: p.resource.tags,
      requirement: p.offer,
      bazaar: p.bazaar,
      expiresAt: listingExpiresAt
    }, (td) => merchantSigner.signTypedData(td));

    const paymentPayload = {
      x402Version: 2,
      resource: p.resource,
      accepted: p.offer,
      payload: { signedTransaction },
      extensions: {
        bazaar: p.bazaar,
        [MERCHANT_LISTING_EXTENSION]: proof.extension
      }
    };
    const sigHdr = Buffer.from(JSON.stringify(paymentPayload)).toString('base64');
    const resp = await fetch(p.url, {
      method: p.route.method || 'POST',
      headers: { 'content-type': 'application/json', 'PAYMENT-SIGNATURE': sigHdr },
      body: p.route.method === 'GET' ? undefined : JSON.stringify(p.route.exampleInput || {}),
      signal: AbortSignal.timeout(75000)
    });
    const body = await resp.json().catch(() => null);
    let extResp = null;
    const extHdr = resp.headers.get('extension-responses');
    if (extHdr) {
      try { extResp = JSON.parse(Buffer.from(extHdr, 'base64').toString('utf8')); } catch { /* ignore */ }
    }
    results.push({
      url: p.url,
      http_status: resp.status,
      amount_usdc: formatAtomic(amountAtomic, 6, 6),
      tx_hash: body?.payment_receipt?.transaction || body?.receipt?.tx_hash || null,
      bazaar_status: resp.headers.get('x-incentiv-bazaar-status') || extResp?.bazaar?.status || body?.bazaar_status?.status || null,
      bazaar_detail: extResp?.bazaar || body?.bazaar_status || null
    });
    await delay(250);
  }

  // Allow facilitator snapshot to settle briefly, then query /discovery/resources
  await delay(1500);
  const discRes = await fetch(`${INCENTIV_CHAIN.facilitatorUrl}/discovery/resources?payTo=${merchantPayTo}&limit=100`);
  const discJson = await discRes.json().catch(() => null);

  console.log(JSON.stringify({
    mode: 'live',
    origin: cfg.origin,
    payTo: merchantPayTo,
    attempted: results.length,
    succeeded_2xx: results.filter((r) => r.http_status >= 200 && r.http_status < 300).length,
    bazaar_live_count: discJson?.items?.length ?? null,
    results
  }, null, 2));
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exitCode = 1;
});
