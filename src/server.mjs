import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { keccak256 } from 'viem';
import { BY_PATH, ENDPOINTS, buildManifest, buildOpenApi, buildWellKnownX402 } from './catalog.mjs';
import { INCENTIV_CHAIN } from './registry/mainnet.mjs';
import { ADDR_RE, UpstreamError, ValidationError } from './lib/math.mjs';
import { buildAcceptsForEndpoint, settleViaFacilitator, verifyPaymentPayloadLocally, verifyViaFacilitator } from './lib/x402-gate.mjs';
import { buildA2AAgentCard, buildRegistrationCard, buildSellerBlock } from './lib/erc8004.mjs';
import { buildBazaarExtension, sanitizeBazaarDescription, sanitizeBazaarTags } from './lib/bazaar.mjs';
import {
  API_CATALOG_CONTENT_TYPE,
  SKILL_PATH,
  agentSkillMd,
  agentSkillsIndex,
  apiCatalog,
  linkHeader,
  llmsTxt,
  mcpServerCard,
  robotsTxt,
  sitemapXml
} from './lib/agent-ready.mjs';
import { createReceiptSigner, createReplayGuard } from './lib/receipts.mjs';
import { RECEIPT_ID_RE, createPqReceiptEngine } from './lib/pq-receipts.mjs';
import { computeCodeFingerprint, readBuildSha } from './lib/runtime-fingerprint.mjs';
import { DEFAULT_STATUS_FILE, readGuardianStatus, renderStatusHtml } from './lib/status-page.mjs';
import { handleLadder, ladderEnabled } from './lib/settlement-ladder.mjs';

export const DEFAULT_PAYTO = '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9';
// Vault/ERC-8004 owner wallet isolated from merchant payTo settlement
export const VAULT_NON_PAYTO_DENYLIST = new Set([
  '0xfcc1d28ad797d65cddb2a7219c5be6b062653cb3'
]);

function readJsonBody(req, limitBytes = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        req.destroy();
        reject(new ValidationError('Request body exceeds 64 KB limit'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new ValidationError('Request JSON body must be an object'));
        }
        resolve(parsed);
      } catch {
        reject(new ValidationError('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj, extraHeaders = {}, headOnly = false) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(headOnly ? undefined : body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(text),
    ...extraHeaders
  });
  res.end(text);
}

function paymentProofKey(payment, localCheck) {
  if (localCheck && localCheck.userOpHash) return `userop:${localCheck.userOpHash}`;
  const st = payment?.payload?.signedTransaction;
  if (typeof st === 'string' && /^0x02[0-9a-fA-F]+$/.test(st)) {
    return `eoa:${keccak256(st).toLowerCase()}`;
  }
  return null;
}

function paymentRequestId(payment, localCheck) {
  if (localCheck && localCheck.userOpHash) return String(localCheck.userOpHash).toLowerCase();
  const st = payment?.payload?.signedTransaction;
  if (typeof st === 'string' && /^0x02[0-9a-fA-F]+$/.test(st)) {
    return keccak256(st).toLowerCase();
  }
  const authNonce = payment?.payload?.authorization?.nonce;
  if (typeof authNonce === 'string' && authNonce) return authNonce.toLowerCase();
  return '0x' + '00'.repeat(32);
}

function parseBuyerAgentId(headerVal) {
  if (!headerVal) return null;
  const s = String(headerVal).trim();
  if (/^(0|[1-9]\d{0,29})$/.test(s)) return s;
  if (/^eip155:\d{1,10}:(0x[0-9a-fA-F]{40}):\d+$/.test(s)) return s;
  if (ADDR_RE.test(s)) return s;
  return null;
}

function extractClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim().toLowerCase();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim().toLowerCase();
  return String(req.socket?.remoteAddress || 'unknown').toLowerCase();
}

function createPaymentRateLimiter({ maxPerMinute = 60, maxIps = 10_000 } = {}) {
  const windowMs = 60_000;
  const hits = new Map();
  const rpm = Number.isFinite(maxPerMinute) && maxPerMinute > 0 ? Math.floor(maxPerMinute) : 0;
  const ipCap = Number.isInteger(maxIps) && maxIps > 0 ? maxIps : 10_000;

  return function check(ip, nowMs = Date.now()) {
    if (rpm <= 0) return { ok: true };
    const key = String(ip || 'unknown').toLowerCase();
    const cutoff = nowMs - windowMs;
    const prev = hits.get(key) || [];
    const recent = prev.filter((t) => t > cutoff);
    if (recent.length >= rpm) {
      hits.delete(key);
      hits.set(key, recent);
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - nowMs) / 1000));
      return { ok: false, retryAfterSec };
    }
    recent.push(nowMs);
    if (!hits.has(key) && hits.size >= ipCap) {
      for (const [k, arr] of hits) {
        if (!arr.length || arr[arr.length - 1] <= cutoff) hits.delete(k);
      }
      while (hits.size >= ipCap) {
        const oldest = hits.keys().next().value;
        if (oldest === undefined) break;
        hits.delete(oldest);
      }
    }
    hits.delete(key);
    hits.set(key, recent);
    return { ok: true };
  };
}

export function createServer(opts = {}) {
  const payTo = String(opts.payTo || process.env.INCENTIV_PAYTO || DEFAULT_PAYTO).trim();
  if (!ADDR_RE.test(payTo)) throw new Error(`Invalid INCENTIV_PAYTO address: ${payTo}`);
  if (VAULT_NON_PAYTO_DENYLIST.has(payTo.toLowerCase())) {
    throw new Error(`Refusing Vault/ERC-8004 owner address isolated from merchant payTo settlement: ${payTo}`);
  }
  const cfg = {
    payTo,
    useropEnabled: opts.useropEnabled ?? (process.env.INCENTIV_USEROP_ENABLED !== 'false'),
    freePreview: opts.freePreview ?? (process.env.X402_FREE_PREVIEW === 'true'),
    publicOrigin: (opts.publicOrigin || process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:4021').replace(/\/+$/, '')
  };
  cfg.settlementLadder = opts.settlementLadder ?? ladderEnabled(cfg.publicOrigin);
  const envRpmRaw = process.env.X402_RATE_LIMIT_RPM;
  const envRpm = envRpmRaw !== undefined && envRpmRaw !== '' ? Number(envRpmRaw) : 60;
  const rateLimitPerMinute = opts.rateLimitPerMinute ?? (Number.isFinite(envRpm) ? envRpm : 60);
  const checkPaymentRateLimit = createPaymentRateLimiter({
    maxPerMinute: rateLimitPerMinute,
    maxIps: opts.maxRateLimitIps ?? 10_000
  });
  const settleFn = opts.settleFn || settleViaFacilitator;
  const verifyFn = opts.verifyFn || (opts.settleFn ? async () => ({ ok: true }) : verifyViaFacilitator);
  const receiptSigner = opts.receiptSigner || createReceiptSigner();
  const replayGuard = opts.replayGuard || createReplayGuard();
  const pqReceipts = opts.pqReceipts || createPqReceiptEngine(opts.pqOptions || { env: opts.env || process.env });
  const buildSha = readBuildSha();
  const codeFingerprint = computeCodeFingerprint();

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const p = url.pathname;
    const origin = cfg.publicOrigin;

    if (req.method === 'GET' && p === '/') {
      const seller = buildSellerBlock(origin, cfg);
      return sendJson(res, 200, {
        service: 'incentiv-x402-100',
        network: INCENTIV_CHAIN.network,
        chain_id: INCENTIV_CHAIN.id,
        non_custodial: true,
        total_endpoints: ENDPOINTS.length,
        ...(seller ? { erc8004: seller } : {}),
        discovery: {
          x402: `${origin}/.well-known/x402`,
          x402_incentiv: `${origin}/.well-known/x402-incentiv`,
          erc8004: `${origin}/.well-known/agent-registration.json`,
          a2a: `${origin}/.well-known/agent-card.json`,
          a2a_alias: `${origin}/.well-known/agent.json`,
          api_catalog: `${origin}/.well-known/api-catalog`,
          mcp_server_card: `${origin}/.well-known/mcp/server-card.json`,
          agent_skills: `${origin}/.well-known/agent-skills/index.json`,
          openapi: `${origin}/openapi.json`,
          llms_txt: `${origin}/llms.txt`,
          receipt_keys: `${origin}/receipts/keys`,
          receipt_pq_keys: `${origin}/receipts/pq-keys`,
          status: `${origin}/status`,
          status_json: `${origin}/status.json`
        }
      }, { Link: linkHeader(origin) });
    }

    if (req.method === 'GET' && (p === '/status' || p === '/status.json')) {
      const seller = buildSellerBlock(origin, cfg);
      const statusFile = opts.statusFile || process.env.GUARDIAN_STATUS_FILE || DEFAULT_STATUS_FILE;
      const guardian = readGuardianStatus(statusFile);
      const pqStatus = pqReceipts.status();
      const payload = {
        status: (guardian && guardian.ok === false) || pqStatus.status === 'degraded' ? 'degraded' : 'ok',
        service: 'incentiv-x402-100',
        build_sha: buildSha,
        code_fingerprint: codeFingerprint,
        network: INCENTIV_CHAIN.network,
        chain_id: INCENTIV_CHAIN.id,
        public_origin: origin,
        payTo: cfg.payTo,
        schemes: cfg.useropEnabled ? ['incentiv-eoa-tx', 'incentiv-userop'] : ['incentiv-eoa-tx'],
        total_endpoints: ENDPOINTS.length,
        erc8004_agent_id: seller ? seller.agent_id : null,
        receipt_pq: pqStatus,
        status_file: statusFile,
        checked_at: new Date().toISOString(),
        guardian
      };
      if (p === '/status.json') {
        return sendJson(res, 200, payload);
      }
      return sendText(res, 200, renderStatusHtml(payload), 'text/html; charset=utf-8');
    }

    if (req.method === 'GET' && p === '/health') {
      const seller = buildSellerBlock(origin, cfg);
      const pqStatus = pqReceipts.status();
      return sendJson(res, 200, {
        status: pqStatus.status === 'degraded' ? 'degraded' : 'ok',
        service: 'incentiv-x402-100',
        build_sha: buildSha,
        code_fingerprint: codeFingerprint,
        network: INCENTIV_CHAIN.network,
        chain_id: INCENTIV_CHAIN.id,
        payTo: cfg.payTo,
        schemes: cfg.useropEnabled ? ['incentiv-eoa-tx', 'incentiv-userop'] : ['incentiv-eoa-tx'],
        free_preview: cfg.freePreview,
        total_endpoints: ENDPOINTS.length,
        ...(seller ? { erc8004_agent_id: seller.agent_id, erc8004_registry: seller.registry } : {}),
        receipt_key_id: receiptSigner.keyId,
        receipt_pq: pqStatus,
        ...replayGuard.stats()
      });
    }

    const isGetOrHead = req.method === 'GET' || req.method === 'HEAD';
    const isHead = req.method === 'HEAD';
    if (isGetOrHead && p === '/.well-known/x402-incentiv') {
      return sendJson(res, 200, { network: INCENTIV_CHAIN.network, payTo: [cfg.payTo] }, {}, isHead);
    }
    if (isGetOrHead && p === '/.well-known/x402') {
      return sendJson(res, 200, buildWellKnownX402(origin, cfg), {}, isHead);
    }
    if (isGetOrHead && p === '/.well-known/agent-registration.json') {
      return sendJson(res, 200, buildRegistrationCard(origin, cfg), {}, isHead);
    }
    if (isGetOrHead && (p === '/.well-known/agent-card.json' || p === '/.well-known/agent.json')) {
      return sendJson(res, 200, buildA2AAgentCard(origin, cfg, ENDPOINTS, process.env, pqReceipts), {}, isHead);
    }
    if (req.method === 'GET' && p === '/.well-known/api-catalog') {
      return sendJson(res, 200, apiCatalog(origin), { 'content-type': API_CATALOG_CONTENT_TYPE });
    }
    if (req.method === 'GET' && p === '/.well-known/mcp/server-card.json') {
      return sendJson(res, 200, mcpServerCard(origin, ENDPOINTS, cfg));
    }
    if (req.method === 'GET' && p === '/.well-known/agent-skills/index.json') {
      return sendJson(res, 200, agentSkillsIndex(origin));
    }
    if (req.method === 'GET' && p === SKILL_PATH) {
      return sendText(res, 200, agentSkillMd(origin), 'text/markdown; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/llms.txt') {
      return sendText(res, 200, llmsTxt(origin, ENDPOINTS), 'text/plain; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/robots.txt') {
      return sendText(res, 200, robotsTxt(origin), 'text/plain; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/sitemap.xml') {
      return sendText(res, 200, sitemapXml(origin), 'application/xml; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/openapi.json') {
      return sendJson(res, 200, buildOpenApi(origin, cfg));
    }
    if (req.method === 'GET' && p === '/catalog') {
      return sendJson(res, 200, buildManifest());
    }
    if (req.method === 'GET' && p === '/receipts/keys') {
      return sendJson(res, 200, receiptSigner.publicKeyInfo());
    }
    if (req.method === 'GET' && p === '/receipts/pq-keys') {
      const k = pqReceipts.keysRoute();
      return sendJson(res, k.status, k.body);
    }
    const pqMatch = req.method === 'GET' ? /^\/receipts\/([a-z0-9_-]{8,80})\/pq$/.exec(p) : null;
    if (pqMatch) {
      const recId = pqMatch[1];
      if (!RECEIPT_ID_RE.test(recId)) {
        return sendJson(res, 400, { error: 'invalid_receipt_id', receipt_id: recId });
      }
      const stored = pqReceipts.getStored(recId);
      if (!stored) {
        return sendJson(res, 404, { error: 'pq_receipt_not_found', receipt_id: recId });
      }
      return sendJson(res, 200, stored);
    }
    if (req.method === 'GET' && p === '/receipts/stats') {
      return sendJson(res, 200, { key_id: receiptSigner.keyId, receipt_pq: pqReceipts.status(), ...replayGuard.stats() });
    }
    if (req.method === 'POST' && p === '/receipts/verify') {
      let body;
      try { body = await readJsonBody(req); } catch (e) {
        return sendJson(res, e.status || 400, { error: e.code || 'invalid_input', message: e.message });
      }
      const ver = receiptSigner.verifyReceipt(body.receipt, body.signature);
      return sendJson(res, ver.valid ? 200 : 400, ver);
    }
    if (req.method === 'POST' && p === '/receipts/pq-verify') {
      let body;
      try { body = await readJsonBody(req); } catch (e) {
        return sendJson(res, e.status || 400, { error: e.code || 'invalid_input', message: e.message });
      }
      const k = pqReceipts.keysRoute();
      const facilitatorKeys = body.facilitator_keys || (k.status === 200 ? k.body : null);
      const ver = pqReceipts.verify(body.receipt_pq, {
        facilitatorKeys,
        expect: body.expect || {},
        allowUnchecked: ['settlement']
      });
      return sendJson(res, ver.ok ? 200 : 400, ver);
    }

    const ep = BY_PATH.get(p);
    if (!ep && cfg.settlementLadder && (await handleLadder(req, res, p, url))) {
      return;
    }
    if (!ep) {
      return sendJson(res, 404, { error: 'not_found', path: p, catalog: '/catalog' });
    }
    if (req.method !== ep.method) {
      return sendJson(res, 405, { error: 'method_not_allowed', expected: ep.method });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return sendJson(res, e.status || 400, { error: e.code || 'invalid_input', message: e.message });
    }

    const params = body && body.params && typeof body.params === 'object' ? body.params : body;
    const buyerAgentId = parseBuyerAgentId(req.headers['x-agent-id']);

    if (!cfg.freePreview) {
      const sigHeader = req.headers['payment-signature'] || req.headers['x-payment'];
      const accepts = buildAcceptsForEndpoint(ep, cfg);
      const seller = buildSellerBlock(origin, cfg);
      if (!sigHeader) {
        const cleanTags = sanitizeBazaarTags(ep.tags);
        const challenge = {
          x402Version: 2,
          resource: {
            url: `${origin}${ep.path}`,
            description: sanitizeBazaarDescription(ep.description) || ep.title,
            mimeType: 'application/json',
            serviceName: 'Incentiv x402 Suite',
            ...(cleanTags ? { tags: cleanTags } : {})
          },
          accepts,
          extensions: {
            bazaar: buildBazaarExtension(ep)
          },
          ...(seller ? { seller } : {})
        };
        const b64 = Buffer.from(JSON.stringify(challenge)).toString('base64');
        return sendJson(res, 402, challenge, { 'payment-required': b64 });
      }
      const rl = checkPaymentRateLimit(extractClientIp(req));
      if (!rl.ok) {
        return sendJson(
          res,
          429,
          { error: 'rate_limited', retry_after_seconds: rl.retryAfterSec, charged: false },
          { 'retry-after': String(rl.retryAfterSec) }
        );
      }
      let payment;
      try {
        payment = JSON.parse(Buffer.from(String(sigHeader), 'base64').toString('utf8'));
      } catch {
        return sendJson(res, 402, { error: 'invalid_payment_header', charged: false });
      }
      const scheme = payment?.accepted?.scheme;
      const matchedReq = accepts.find((a) => a.scheme === scheme);
      if (!matchedReq) {
        return sendJson(res, 402, { error: 'scheme_not_offered', charged: false, accepts });
      }
      const localCheck = await verifyPaymentPayloadLocally(payment, matchedReq);
      if (!localCheck.ok) {
        return sendJson(res, 402, { error: 'payment_not_verified', reason: localCheck.reason, charged: false });
      }
      const proofKey = paymentProofKey(payment, localCheck);
      if (!proofKey) {
        return sendJson(res, 402, { error: 'payment_not_verified', reason: 'invalid_payload', charged: false });
      }
      const begin = replayGuard.tryBegin(proofKey);
      if (!begin.ok) {
        if (begin.status === 'settled') {
          return sendJson(res, 409, {
            error: 'payment_already_settled',
            charged: false,
            prior_receipt: begin.prior
          });
        }
        if (begin.status === 'uncertain') {
          return sendJson(res, 409, {
            error: 'settlement_uncertain',
            charged: false,
            prior_attempt: begin.prior
          });
        }
        return sendJson(res, 409, {
          error: 'payment_in_flight',
          charged: false
        });
      }

      let ver;
      try {
        ver = await verifyFn(payment, matchedReq);
      } catch (e) {
        replayGuard.release(proofKey);
        return sendJson(res, 402, {
          error: 'payment_not_verified',
          reason: 'facilitator_verify_error',
          detail: { message: String(e?.message || e) },
          charged: false
        });
      }
      if (!ver || !ver.ok) {
        replayGuard.release(proofKey);
        return sendJson(res, 402, {
          error: 'payment_not_verified',
          reason: ver?.reason || ver?.detail?.invalidReason || 'facilitator_rejected',
          detail: ver?.detail || null,
          charged: false
        });
      }

      // Run-Before-Settle: execute the non-custodial read handler AFTER cryptographic local payment
      // verification, atomic replay reservation, and free facilitator /verify, and BEFORE broadcasting
      // settlement to the facilitator. Any ValidationError (400), UpstreamError (502), or runtime error (500)
      // releases the in-flight reservation and returns charged:false so a buyer is NEVER charged for a failed call.
      let result;
      try {
        result = await ep.handler(params, { cfg, preSettlement: true });
      } catch (e) {
        replayGuard.release(proofKey);
        if (e instanceof ValidationError) {
          return sendJson(res, 400, { error: e.code, message: e.message, detail: e.detail, charged: false });
        }
        if (e instanceof UpstreamError) {
          return sendJson(res, 502, { error: e.code, message: e.message, detail: e.detail, charged: false });
        }
        return sendJson(res, 500, { error: 'internal_error', message: String(e?.message || e), charged: false });
      }

      let settled;
      try {
        settled = await settleFn(payment, matchedReq);
      } catch (e) {
        settled = { ok: false, status: 503, charged: 'unknown', detail: { message: String(e?.message || e) } };
      }
      if (!settled || !settled.ok) {
        if (settled && settled.charged === false) {
          replayGuard.release(proofKey);
        } else {
          replayGuard.markUncertain(proofKey, {
            endpoint: ep.path,
            charged: settled?.charged ?? 'unknown',
            detail: settled?.detail || null
          });
        }
        return sendJson(res, settled?.status || 503, {
          error: 'settlement_failed',
          charged: settled?.charged ?? 'unknown',
          detail: settled?.detail || null
        });
      }

      const payerAddr = settled.receipt.payer || localCheck.payer;
      const settledNetwork = settled.receipt.network || INCENTIV_CHAIN.network;
      const signed = receiptSigner.issueReceipt({
        txHash: settled.receipt.transaction,
        network: settledNetwork,
        scheme,
        payer: payerAddr,
        payTo: cfg.payTo,
        amountAtomic: matchedReq.amount,
        endpoint: ep.path,
        evidenceHash: result.evidence_hash,
        buyerAgentId
      });
      replayGuard.claim(proofKey, { receipt_id: signed.receipt.receipt_id, tx_hash: settled.receipt.transaction, endpoint: ep.path });
      const feedbackHint = seller
        ? {
            erc8004_feedback_hint: {
              agent_id: seller.agent_id,
              registry: seller.registry,
              scan_url: `https://8004scan.io/agents/base/${seller.agent_id}`
            }
          }
        : {};
      const basePaidBody = {
        ...result,
        payment_receipt: settled.receipt,
        signed_receipt: signed,
        ...feedbackHint,
        ...(settled.extensionResponses ? { bazaar_status: settled.extensionResponses.bazaar || settled.extensionResponses } : {})
      };
      const finalPaidBody = pqReceipts.finalize(basePaidBody, {
        protocol: 'x402/2',
        scheme,
        network: settledNetwork,
        asset: matchedReq.asset,
        amount: matchedReq.amount,
        payer: payerAddr,
        payee: cfg.payTo,
        txHash: settled.receipt.transaction,
        requestId: paymentRequestId(payment, localCheck),
        receiptId: signed.receipt.receipt_id,
        resourceUrl: `${origin}${ep.path}`,
        settledAt: signed.receipt.issued_at
      }, opts.pqDeps);
      const pr = Buffer.from(JSON.stringify({
        settlement: settled.receipt,
        signed_receipt: signed,
        ...(finalPaidBody.receipt_pq ? { receipt_pq_digest: JSON.parse(finalPaidBody.receipt_pq).attestation_digest } : {}),
        ...feedbackHint
      })).toString('base64');
      const extraHeaders = { 'payment-response': pr };
      if (settled.extensionResponsesRaw) {
        extraHeaders['extension-responses'] = settled.extensionResponsesRaw;
      }
      if (settled.extensionResponses?.bazaar) {
        extraHeaders['x-incentiv-bazaar-status'] = String(settled.extensionResponses.bazaar.status || 'unknown');
      }
      return sendJson(
        res,
        200,
        finalPaidBody,
        extraHeaders
      );
    }

    try {
      const result = await ep.handler(params, { cfg, freePreview: true });
      return sendJson(res, 200, result);
    } catch (e) {
      if (e instanceof ValidationError) {
        return sendJson(res, 400, { error: e.code, message: e.message, detail: e.detail });
      }
      if (e instanceof UpstreamError) {
        return sendJson(res, 502, { error: e.code, message: e.message, detail: e.detail });
      }
      return sendJson(res, 500, { error: 'internal_error', message: String(e?.message || e) });
    }
  });
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const port = Number(process.env.PORT || 4021);
  const srv = createServer();
  srv.listen(port, '127.0.0.1', () => {
    console.log(`incentiv-x402-100 listening on http://127.0.0.1:${port} (${ENDPOINTS.length} endpoints on eip155:24101)`);
  });
}
