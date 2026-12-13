import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { BY_PATH, ENDPOINTS, buildManifest, buildOpenApi, buildWellKnownX402 } from './catalog.mjs';
import { INCENTIV_CHAIN } from './registry/mainnet.mjs';
import { ADDR_RE, UpstreamError, ValidationError } from './lib/math.mjs';
import { buildAcceptsForEndpoint, settleViaFacilitator, verifyPaymentPayloadLocally } from './lib/x402-gate.mjs';

const DEFAULT_PAYTO = '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3';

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

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

export function createServer(opts = {}) {
  const payTo = String(opts.payTo || process.env.INCENTIV_PAYTO || DEFAULT_PAYTO).trim();
  if (!ADDR_RE.test(payTo)) throw new Error(`Invalid INCENTIV_PAYTO address: ${payTo}`);
  const cfg = {
    payTo,
    useropEnabled: opts.useropEnabled ?? (process.env.INCENTIV_USEROP_ENABLED !== 'false'),
    freePreview: opts.freePreview ?? (process.env.X402_FREE_PREVIEW === 'true'),
    publicOrigin: (opts.publicOrigin || process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:4021').replace(/\/+$/, '')
  };

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const p = url.pathname;
    const origin = cfg.publicOrigin;

    if (req.method === 'GET' && p === '/health') {
      return sendJson(res, 200, {
        status: 'ok',
        service: 'incentiv-x402-100',
        network: INCENTIV_CHAIN.network,
        chain_id: INCENTIV_CHAIN.id,
        payTo: cfg.payTo,
        schemes: cfg.useropEnabled ? ['incentiv-eoa-tx', 'incentiv-userop'] : ['incentiv-eoa-tx'],
        free_preview: cfg.freePreview,
        total_endpoints: ENDPOINTS.length
      });
    }

    if (req.method === 'GET' && p === '/.well-known/x402-incentiv') {
      return sendJson(res, 200, { network: INCENTIV_CHAIN.network, payTo: [cfg.payTo] });
    }

    if (req.method === 'GET' && p === '/.well-known/x402') {
      return sendJson(res, 200, buildWellKnownX402(origin, cfg));
    }

    if (req.method === 'GET' && p === '/openapi.json') {
      return sendJson(res, 200, buildOpenApi(origin));
    }

    if (req.method === 'GET' && p === '/catalog') {
      return sendJson(res, 200, buildManifest());
    }

    const ep = BY_PATH.get(p);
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

    if (!cfg.freePreview) {
      const sigHeader = req.headers['payment-signature'] || req.headers['x-payment'];
      const accepts = buildAcceptsForEndpoint(ep, cfg);
      if (!sigHeader) {
        const challenge = {
          x402Version: 2,
          resource: { url: `${origin}${ep.path}`, description: ep.description, mimeType: 'application/json' },
          accepts
        };
        const b64 = Buffer.from(JSON.stringify(challenge)).toString('base64');
        return sendJson(res, 402, challenge, { 'payment-required': b64 });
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
      const settled = await settleViaFacilitator(payment, matchedReq);
      if (!settled.ok) {
        return sendJson(res, settled.status, { error: 'settlement_failed', charged: settled.charged, detail: settled.detail });
      }
      const result = await ep.handler(params, { cfg, payment: settled.receipt });
      const pr = Buffer.from(JSON.stringify(settled.receipt)).toString('base64');
      return sendJson(res, 200, { ...result, payment_receipt: settled.receipt }, { 'payment-response': pr });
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
