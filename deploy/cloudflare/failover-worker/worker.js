const ROUTES = Object.freeze({
  'incentiv.genesis402.com': {
    primary: 'https://oci-iad-p1.genesis402.com',
    standby: 'https://aws-eu-p1.genesis402.com'
  },
  'incentiv.digitalgiant.xyz': {
    primary: 'https://oci-iad-p2.digitalgiant.xyz',
    standby: 'https://aws-eu-p2.digitalgiant.xyz'
  }
});

const UNPAID_FAILOVER_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
const PAID_PREORIGIN_FAILOVER_STATUSES = new Set([530]);

function withServedBy(res, tag) {
  const headers = new Headers(res.headers);
  headers.set('x-rail-served-by', tag);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function jsonError(status, obj, tag = 'edge') {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-rail-served-by': tag
    }
  });
}

async function fetchOrigin(origin, reqUrl, method, headers, bodyBuf, timeoutMs, fetchImpl) {
  const target = `${origin}${reqUrl.pathname}${reqUrl.search}`;
  const fwdHeaders = new Headers(headers);
  fwdHeaders.set('x-forwarded-host', reqUrl.host);
  return fetchImpl(target, {
    method,
    headers: fwdHeaders,
    body: bodyBuf,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs)
  });
}

export default {
  async fetch(request, env, _ctx, fetchImpl = fetch) {
    const reqUrl = new URL(request.url);
    const pair = ROUTES[reqUrl.hostname.toLowerCase()];
    if (!pair) {
      return jsonError(404, { error: 'unknown_host', host: reqUrl.hostname });
    }
    // Reject protocol-relative / authority-override path tricks cleanly.
    if (reqUrl.pathname.startsWith('//') || reqUrl.pathname.startsWith('/\\')) {
      return jsonError(400, { error: 'invalid_path' });
    }

    const method = request.method.toUpperCase();
    const isPaid = request.headers.has('payment-signature') || request.headers.has('x-payment');
    const primaryTimeoutMs = Math.max(1000, Number(env?.PRIMARY_TIMEOUT_MS || 8000));
    const paidTimeoutMs = Math.max(5000, Number(env?.PAID_TIMEOUT_MS || 75000));
    const timeoutMs = isPaid ? paidTimeoutMs : primaryTimeoutMs;

    let bodyBuf = null;
    if (method !== 'GET' && method !== 'HEAD') {
      bodyBuf = await request.arrayBuffer();
    }

    try {
      const primaryRes = await fetchOrigin(pair.primary, reqUrl, method, request.headers, bodyBuf, timeoutMs, fetchImpl);
      if (!isPaid && UNPAID_FAILOVER_STATUSES.has(primaryRes.status)) {
        const standbyRes = await fetchOrigin(pair.standby, reqUrl, method, request.headers, bodyBuf, primaryTimeoutMs, fetchImpl);
        return withServedBy(standbyRes, 'aws-eu-west-1');
      }
      if (isPaid && PAID_PREORIGIN_FAILOVER_STATUSES.has(primaryRes.status)) {
        const standbyRes = await fetchOrigin(pair.standby, reqUrl, method, request.headers, bodyBuf, paidTimeoutMs, fetchImpl);
        return withServedBy(standbyRes, 'aws-eu-west-1');
      }
      return withServedBy(primaryRes, 'oci-iad');
    } catch (err) {
      if (isPaid) {
        // Paid transaction may have already reached Oracle Cloud; never double-replay automatically.
        return jsonError(504, {
          error: 'primary_timeout',
          charged: 'unknown',
          message: 'Check /receipts before retrying.',
          detail: err?.name || 'Error'
        }, 'oci-iad');
      }
      try {
        const standbyRes = await fetchOrigin(pair.standby, reqUrl, method, request.headers, bodyBuf, primaryTimeoutMs, fetchImpl);
        return withServedBy(standbyRes, 'aws-eu-west-1');
      } catch (fbErr) {
        return jsonError(502, {
          error: 'all_origins_unavailable',
          detail: fbErr?.message || String(fbErr)
        }, 'aws-eu-west-1');
      }
    }
  }
};
