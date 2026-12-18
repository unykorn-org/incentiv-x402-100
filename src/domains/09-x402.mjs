import { getAddress } from 'viem';
import { ABIS, CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { facilitatorGet, incentivClient, readContractSafe, wrapResult } from '../lib/clients.mjs';
import { formatAtomic, mulDiv, optInt, parseUint, reqAddress, reqSafeHttpsUrl, reqString, sameAddr, ValidationError } from '../lib/math.mjs';
import { verifyPaymentPayloadLocally } from '../lib/x402-gate.mjs';
import { SAMPLE_USEROP_CHECK } from '../lib/sample-userop.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `x402-${slug}`,
  domain: 'x402-protocol',
  method: 'POST',
  path: `/incentiv/x402/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'x402', 'bazaar', 'facilitator', slug],
  inputSchema,
  exampleInput,
  handler
});

export const endpoints = [
  ep(
    'facilitator-health',
    'Incentiv x402 Facilitator Health & Latency',
    'Probes GET https://x402.incentiv.io/health and reports live RPC, bundler, and response latency.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const r = await facilitatorGet('/health');
      return wrapResult('x402-facilitator-health', {}, {
        facilitator: INCENTIV_CHAIN.facilitatorUrl,
        http_status: r.status,
        latency_ms: r.ms,
        body: r.json
      }, [{ kind: 'facilitator', url: r.url }]);
    }
  ),

  ep(
    'facilitator-schemes',
    'Incentiv Facilitator Supported Schemes & Extensions',
    'Queries GET https://x402.incentiv.io/supported for active x402 v2 schemes, networks, extensions, and signers.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const r = await facilitatorGet('/supported');
      return wrapResult('x402-facilitator-schemes', {}, {
        facilitator: INCENTIV_CHAIN.facilitatorUrl,
        http_status: r.status,
        latency_ms: r.ms,
        supported: r.json
      }, [{ kind: 'facilitator', url: r.url }]);
    }
  ),

  ep(
    'bazaar-search',
    'Search Live Incentiv x402 Bazaar Directory',
    'Queries https://x402.incentiv.io/discovery/resources and filters listings by query, tag, host, scheme, or integer maxAmountAtomic.',
    '1500',
    { type: 'object', properties: { query: { type: 'string' }, tag: { type: 'string' }, host: { type: 'string' }, scheme: { type: 'string' }, maxAmountAtomic: { type: 'string' }, limit: { type: 'integer' } } },
    { tag: 'inference', limit: 10 },
    async (p) => {
      const limit = optInt(p, 'limit', 1, 50, 20);
      const r = await facilitatorGet('/discovery/resources?limit=50');
      let items = Array.isArray(r.json?.items) ? r.json.items : [];
      if (p.query) {
        const q = String(p.query).toLowerCase();
        items = items.filter((it) => JSON.stringify(it).toLowerCase().includes(q));
      }
      if (p.tag) {
        const tag = String(p.tag).toLowerCase();
        items = items.filter((it) => Array.isArray(it.tags) && it.tags.some((t) => String(t).toLowerCase() === tag));
      }
      if (p.host) {
        const h = String(p.host).toLowerCase();
        items = items.filter((it) => { try { return new URL(it.resource).host.toLowerCase() === h; } catch { return false; } });
      }
      if (p.scheme) {
        items = items.filter((it) => Array.isArray(it.accepts) && it.accepts.some((a) => a.scheme === p.scheme));
      }
      if (p.maxAmountAtomic) {
        const cap = parseUint(p.maxAmountAtomic, 'maxAmountAtomic');
        items = items.filter((it) => Array.isArray(it.accepts) && it.accepts.some((a) => /^[0-9]+$/.test(String(a.amount)) && BigInt(a.amount) <= cap));
      }
      return wrapResult('x402-bazaar-search', { query: p.query || null, tag: p.tag || null, limit }, {
        total_fetched: (r.json?.items || []).length,
        matched_count: items.length,
        items: items.slice(0, limit)
      }, [{ kind: 'facilitator', url: r.url }]);
    }
  ),

  ep(
    'bazaar-analytics',
    'Incentiv x402 Bazaar Ecosystem Analytics',
    'Analyzes live Incentiv Bazaar listings across hosts, schemes, tags, and integer min/max USDC prices.',
    '2000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const r = await facilitatorGet('/discovery/resources?limit=50');
      const items = Array.isArray(r.json?.items) ? r.json.items : [];
      const hosts = {};
      const schemes = {};
      const tags = {};
      let minAmt = null;
      let maxAmt = 0n;
      for (const it of items) {
        try {
          const h = new URL(it.resource).host;
          hosts[h] = (hosts[h] || 0) + 1;
        } catch { /* ignore */ }
        for (const t of it.tags || []) tags[t] = (tags[t] || 0) + 1;
        for (const a of it.accepts || []) {
          schemes[a.scheme] = (schemes[a.scheme] || 0) + 1;
          if (/^[1-9][0-9]*$/.test(String(a.amount))) {
            const amt = BigInt(a.amount);
            if (minAmt === null || amt < minAmt) minAmt = amt;
            if (amt > maxAmt) maxAmt = amt;
          }
        }
      }
      return wrapResult('x402-bazaar-analytics', {}, {
        total_items: items.length,
        hosts,
        schemes,
        top_tags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 15),
        min_price_usdc: minAmt !== null ? formatAtomic(minAmt, 6, 6) : null,
        max_price_usdc: formatAtomic(maxAmt, 6, 6)
      }, [{ kind: 'facilitator', url: r.url }]);
    }
  ),

  ep(
    'validate-well-known',
    'Validate Merchant /.well-known/x402-incentiv',
    'Fetches an SSRF-guarded HTTPS merchant /.well-known/x402-incentiv document (no redirects) and checks Incentiv Bazaar verification rules.',
    '1500',
    { type: 'object', properties: { origin: { type: 'string' } }, required: ['origin'] },
    { origin: 'https://twin.unykorn.org' },
    async (p) => {
      const safeUrl = reqSafeHttpsUrl(p, 'origin');
      const origin = new URL(safeUrl).origin;
      const target = `${origin}/.well-known/x402-incentiv`;
      const res = await fetch(target, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
      const ct = res.headers.get('content-type') || '';
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not json */ }
      const issues = [];
      if (res.status !== 200) issues.push(`http_status_${res.status}`);
      if (!ct.includes('application/json')) issues.push('content_type_not_json');
      if (!json || json.network !== INCENTIV_CHAIN.network) issues.push('network_not_eip155_24101');
      const payTos = Array.isArray(json?.payTo) ? json.payTo : [];
      if (payTos.length === 0 || payTos.some((a) => !/^0x[0-9a-fA-F]{40}$/.test(String(a)))) issues.push('invalid_or_empty_payTo');
      return wrapResult('x402-validate-well-known', { origin }, {
        url: target,
        http_status: res.status,
        content_type: ct,
        valid_for_incentiv_discovery: issues.length === 0,
        issues,
        document: json
      }, [{ kind: 'http', url: target }]);
    }
  ),

  ep(
    'lint-challenge',
    'Lint Live HTTP 402 Payment Challenge',
    'Sends an unpaid probe to an SSRF-guarded HTTPS endpoint and validates its x402 v2 Incentiv challenge fields.',
    '2000',
    { type: 'object', properties: { url: { type: 'string' }, method: { type: 'string' } }, required: ['url'] },
    { url: 'https://twin.unykorn.org/v1/chat/completions', method: 'POST' },
    async (p) => {
      const url = reqSafeHttpsUrl(p, 'url');
      const method = String(p.method || 'GET').toUpperCase();
      if (!['GET', 'POST'].includes(method)) throw new ValidationError('params.method must be GET or POST');
      const res = await fetch(url, {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
        body: method === 'POST' ? '{}' : undefined,
        signal: AbortSignal.timeout(12000)
      });
      const text = await res.text();
      let body = null;
      try { body = JSON.parse(text); } catch { /* ignore */ }
      const hdr = res.headers.get('payment-required');
      let decodedHdr = null;
      if (hdr) { try { decodedHdr = JSON.parse(Buffer.from(hdr, 'base64').toString('utf8')); } catch { /* ignore */ } }
      const challenge = decodedHdr || body;
      const accepts = Array.isArray(challenge?.accepts) ? challenge.accepts : [];
      const incOffers = accepts.filter((a) => a && a.network === INCENTIV_CHAIN.network);
      const issues = [];
      if (res.status !== 402) issues.push(`expected_402_got_${res.status}`);
      if (incOffers.length === 0) issues.push('no_eip155_24101_offer');
      for (const o of incOffers) {
        if (!sameAddr(o.asset, CANONICAL_TOKENS.USDC.address)) issues.push(`unexpected_asset_${o.asset}`);
        if (!/^[1-9][0-9]*$/.test(String(o.amount))) issues.push(`non_integer_amount_${o.amount}`);
        if (!o.maxTimeoutSeconds || Number(o.maxTimeoutSeconds) > 300) issues.push('maxTimeoutSeconds_above_300');
      }
      return wrapResult('x402-lint-challenge', { url, method }, {
        http_status: res.status,
        has_payment_required_header: Boolean(hdr),
        incentiv_offers_count: incOffers.length,
        incentiv_offers: incOffers,
        valid: issues.length === 0,
        issues
      }, [{ kind: 'http', url }]);
    }
  ),

  ep(
    'decode-payment',
    'Offline x402 PAYMENT-SIGNATURE Decoder',
    'Decodes a base64 x402 v2 PAYMENT-SIGNATURE header locally (without broadcasting) and verifies Incentiv fields.',
    '1000',
    { type: 'object', properties: { paymentSignatureBase64: { type: 'string' }, payTo: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['paymentSignatureBase64'] },
    { paymentSignatureBase64: Buffer.from(JSON.stringify({ x402Version: 2, accepted: { scheme: 'incentiv-eoa-tx', network: 'eip155:24101', asset: CANONICAL_TOKENS.USDC.address, amount: '2000', payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9' }, payload: {} })).toString('base64') },
    async (p) => {
      const b64 = reqString(p, 'paymentSignatureBase64', { min: 4, max: 32000 });
      let decoded;
      try { decoded = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')); } catch {
        throw new ValidationError('paymentSignatureBase64 is not valid base64 JSON');
      }
      const req = {
        scheme: decoded?.accepted?.scheme || 'incentiv-eoa-tx',
        asset: CANONICAL_TOKENS.USDC.address,
        payTo: p.payTo ? getAddress(reqAddress(p, 'payTo')) : decoded?.accepted?.payTo,
        amount: p.amountAtomic ? parseUint(p.amountAtomic, 'amountAtomic').toString() : decoded?.accepted?.amount
      };
      let verification = { ok: false, reason: 'missing_requirements' };
      if (req.payTo && req.amount) {
        verification = await verifyPaymentPayloadLocally(decoded, req);
      }
      return wrapResult('x402-decode-payment', {}, {
        x402_version: decoded.x402Version,
        accepted: decoded.accepted,
        local_verification: verification
      }, [{ kind: 'spec', ref: 'IncentivNetwork/incentiv-x402-public' }]);
    }
  ),

  ep(
    'verify-userop-offline',
    'Verify incentiv-userop Payload Against SPEC.md s4.3',
    'Runs full Incentiv SPEC.md section 4.3 verification offline: EntryPoint v0.7 userOpHash, paymentNonceKey binding, and canonical executeBatch decoding. The signature is checked for format only. asOf (unix seconds) checks the deadline against a past time; without it, against now.',
    '1500',
    { type: 'object', properties: { paymentPayload: { type: 'object' }, paymentRequirements: { type: 'object' }, asOf: { type: 'integer' } }, required: ['paymentPayload', 'paymentRequirements'] },
    SAMPLE_USEROP_CHECK,
    async (p) => {
      if (!p.paymentPayload || !p.paymentRequirements) throw new ValidationError('paymentPayload and paymentRequirements are required');
      if (p.asOf !== undefined && typeof p.asOf !== 'number') throw new ValidationError('params.asOf must be a whole number of unix seconds');
      const asOf = optInt(p, 'asOf', 1, 9_999_999_999, Math.floor(Date.now() / 1000));
      const res = await verifyPaymentPayloadLocally(p.paymentPayload, { ...p.paymentRequirements, scheme: 'incentiv-userop' }, asOf);
      return wrapResult('x402-verify-userop-offline', {}, { ...res, checked_as_of: asOf, signature_check: 'format only; the account checks the signature on chain' }, [{ kind: 'spec', ref: 'Incentiv SPEC.md s4.3' }]);
    }
  ),

  ep(
    'merchant-audit',
    'End-to-End Incentiv Merchant Readiness Audit',
    'Audits a merchant origin: checks /.well-known/x402-incentiv, TransferGate blacklist on payTo, facilitator health, and optional sample route 402.',
    '3000',
    { type: 'object', properties: { origin: { type: 'string' }, payTo: { type: 'string' }, samplePath: { type: 'string' } }, required: ['origin', 'payTo'] },
    { origin: 'https://twin.unykorn.org', payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9', samplePath: '/v1/chat/completions' },
    async (p) => {
      const origin = new URL(reqSafeHttpsUrl(p, 'origin')).origin;
      const payTo = getAddress(reqAddress(p, 'payTo'));
      const samplePath = p.samplePath ? String(p.samplePath).startsWith('/') ? String(p.samplePath) : '/' + String(p.samplePath) : '/health';
      const [fac, wk, bl, routeRes] = await Promise.all([
        facilitatorGet('/health'),
        fetch(`${origin}/.well-known/x402-incentiv`, { redirect: 'manual', signal: AbortSignal.timeout(10000) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) })).catch((e) => ({ status: 0, error: String(e) })),
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [payTo] }),
        fetch(`${origin}${samplePath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000) }).then((r) => r.status).catch(() => 0)
      ]);
      return wrapResult('x402-merchant-audit', { origin, payTo, samplePath }, {
        facilitator_ok: fac.status === 200,
        well_known_status: wk.status,
        well_known_ok: wk.status === 200 && wk.json?.network === INCENTIV_CHAIN.network && Array.isArray(wk.json?.payTo) && wk.json.payTo.some((a) => sameAddr(a, payTo)),
        payto_blacklisted: Boolean(bl),
        sample_route_status: routeRes
      }, [{ kind: 'facilitator', url: fac.url }, { kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'fee-and-ratelimit-calc',
    'x402 Throughput & Gas Cost Calculator',
    'Computes hourly call throughput under Incentiv facilitator defaults (120 verify/min, 60 settle/min) and live EOA vs Paymaster gas costs.',
    '1500',
    { type: 'object', properties: { callsPerMinute: { type: 'integer' }, pricePerCallUsdc: { type: 'string' } }, required: ['callsPerMinute'] },
    { callsPerMinute: 30, pricePerCallUsdc: '0.002' },
    async (p) => {
      const cpm = optInt(p, 'callsPerMinute', 1, 500, 30);
      const [gasPrice, pmFee] = await Promise.all([
        incentivClient.getGasPrice(),
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'requiredPaymentUsdc', args: [260000n] })
      ]);
      const eoaCentPerHourWei = BigInt(cpm) * 60n * 65000n * gasPrice;
      const pmUsdcPerHourAtomic = BigInt(cpm) * 60n * pmFee;
      return wrapResult('x402-fee-and-ratelimit-calc', { callsPerMinute: cpm }, {
        facilitator_limits: { verify_per_min: 120, settle_per_min: 60 },
        within_single_address_settle_limit: cpm <= 60,
        eoa_cent_per_hour: formatAtomic(eoaCentPerHourWei, 18, 6),
        paymaster_usdc_per_hour: formatAtomic(pmUsdcPerHourAtomic, 6, 6),
        paymaster_usdc_per_call: formatAtomic(pmFee, 6, 6),
        recommended_min_workers: Math.ceil(cpm / 60)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  )
];
