import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.mjs';
import { ENDPOINTS } from '../src/catalog.mjs';
import { LADDER_PATHS, ladderEnabled } from '../src/lib/settlement-ladder.mjs';

const VAULT_NON_PAYTO_ADDR = '0xfcc1d28ad797d65cddb2a7219c5be6b062653cb3';

function start(opts = {}) {
  const srv = createServer({ freePreview: false, ...opts });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, base: 'http://127.0.0.1:' + srv.address().port })));
}

test('ladder paths never collide with the 100 catalog paths', () => {
  for (const ep of ENDPOINTS) assert.equal(LADDER_PATHS.has(ep.path), false, ep.path);
});

test('ladder enabled only for incentiv.genesis402.com unless overridden', () => {
  assert.equal(ladderEnabled('https://incentiv.genesis402.com', {}), true);
  assert.equal(ladderEnabled('https://incentiv.digitalgiant.xyz', {}), true);
  assert.equal(ladderEnabled('https://twin.unykorn.org', {}), false);
  assert.equal(ladderEnabled('http://127.0.0.1:4021', {}), false);
  assert.equal(ladderEnabled('https://incentiv.genesis402.com', { SETTLEMENT_LADDER: 'false' }), false);
  assert.equal(ladderEnabled('http://127.0.0.1:4021', { SETTLEMENT_LADDER: 'true' }), true);
});

test('disabled origin keeps /watch as 404 not_found', async () => {
  const { srv, base } = await start({ publicOrigin: 'https://twin.unykorn.org' });
  try {
    const r = await fetch(base + '/watch');
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error, 'not_found');
  } finally { srv.close(); }
});

for (const host of ['incentiv.genesis402.com', 'incentiv.digitalgiant.xyz']) test(host + ': /watch, /api/ladder, gold ball; twin rungs rotated to clean payTo (0 blocked); existing routes unchanged', async () => {
  const { srv, base } = await start({ publicOrigin: 'https://' + host });
  try {
    const w = await fetch(base + '/watch');
    assert.equal(w.status, 200);
    assert.match(w.headers.get('content-type'), /text\/html/);
    const html = await w.text();
    assert.match(html, /Settlement Ladder/);
    assert.match(html, /LIVE LOG/);

    const l = await fetch(base + '/api/ladder');
    assert.equal(l.status, 200);
    const j = await l.json();
    assert.equal(j.real_money_moved, false);
    assert.ok(j.rungs.length >= 100);
    const blocked = j.rungs.filter((r) => r.blocked);
    assert.equal(blocked.length, 0);
    assert.equal((j.blocked || []).length, 0);
    const twinRungs = j.rungs.filter((r) => /^twin\.unykorn\.org\//.test(r.endpoint));
    assert.equal(twinRungs.length, 3);
    for (const r of twinRungs) {
      assert.equal(r.blocked, false);
      assert.equal(r.blocked_reason, null);
    }
    const { isDenied } = await import('../demo/settlement-ladder/src/denylist.mjs');
    assert.equal(isDenied(VAULT_NON_PAYTO_ADDR), true);

    for (const p of ['/', '/health', '/status.json', '/.well-known/x402-incentiv', '/catalog']) {
      assert.equal((await fetch(base + p)).status, 200, p);
    }
    const unpaid = await fetch(base + ENDPOINTS[0].path, { method: ENDPOINTS[0].method, headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(unpaid.status, 402);
    assert.equal((await fetch(base + '/api/run', { method: 'POST' })).status, 404);
    const g = await (await fetch(base + '/api/gold')).text();
    assert.match(g, /"verdict":"PASS","checks":17,"passed":17/);
  } finally { srv.close(); }
});
