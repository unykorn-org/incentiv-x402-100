import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.js';

const ENV = { PRIMARY_TIMEOUT_MS: '8000', PAID_TIMEOUT_MS: '75000' };

test('rejects authority override paths with 400', async () => {
  const res = await worker.fetch(new Request('https://incentiv.genesis402.com//attacker.example/steal'), ENV, {});
  assert.equal(res.status, 400);
});

test('routes healthy traffic to Oracle Cloud oci-iad primary', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
  };
  const res = await worker.fetch(new Request('https://incentiv.genesis402.com/health'), ENV, {}, mockFetch);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-rail-served-by'), 'oci-iad');
  assert.deepEqual(calls, ['https://oci-iad-p1.genesis402.com/health']);
});

test('fails over unpaid GET/POST to aws-eu-west-1 when oci-iad returns 502 or throws', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.startsWith('https://oci-iad-p2.')) return new Response('bad gateway', { status: 502 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const res = await worker.fetch(new Request('https://incentiv.digitalgiant.xyz/health'), ENV, {}, mockFetch);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-rail-served-by'), 'aws-eu-west-1');
  assert.deepEqual(calls, ['https://oci-iad-p2.digitalgiant.xyz/health', 'https://aws-eu-p2.digitalgiant.xyz/health']);

  const calls2 = [];
  const mockFetchErr = async (url) => {
    calls2.push(url);
    if (url.startsWith('https://oci-iad-p1.')) throw new Error('timeout');
    return new Response(JSON.stringify({ accepts: [] }), { status: 402 });
  };
  const res2 = await worker.fetch(
    new Request('https://incentiv.genesis402.com/incentiv/aa/derive-smart-account', { method: 'POST', body: '{}' }),
    ENV,
    {},
    mockFetchErr
  );
  assert.equal(res2.status, 402);
  assert.equal(res2.headers.get('x-rail-served-by'), 'aws-eu-west-1');
  assert.equal(calls2.length, 2);
});

test('paid request fails over to aws-eu-west-1 ONLY on 530 tunnel unreachable', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.startsWith('https://oci-iad-p1.')) return new Response('tunnel down', { status: 530 });
    return new Response(JSON.stringify({ settled: true }), { status: 200 });
  };
  const res = await worker.fetch(
    new Request('https://incentiv.genesis402.com/incentiv/aa/derive-smart-account', {
      method: 'POST',
      headers: { 'PAYMENT-SIGNATURE': 'abc123' },
      body: '{}'
    }),
    ENV,
    {},
    mockFetch
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-rail-served-by'), 'aws-eu-west-1');
  assert.equal(calls.length, 2);
});

test('paid request timeout never double-replays and returns 504 charged: unknown', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  };
  const res = await worker.fetch(
    new Request('https://incentiv.digitalgiant.xyz/incentiv/bridge/routes', {
      method: 'POST',
      headers: { 'PAYMENT-SIGNATURE': 'abc123' },
      body: '{}'
    }),
    ENV,
    {},
    mockFetch
  );
  assert.equal(res.status, 504);
  const body = await res.json();
  assert.equal(body.error, 'primary_timeout');
  assert.equal(body.charged, 'unknown');
  assert.equal(calls.length, 1);
});
