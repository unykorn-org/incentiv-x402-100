import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../src/server.mjs';

function startTestServer(opts = {}) {
  const srv = createServer({ freePreview: true, ...opts });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, base: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('GET /status and /status.json serve institutional dashboard with live guardian snapshot', async () => {
  const tmpFile = path.join(os.tmpdir(), `guardian-status-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(tmpFile, JSON.stringify({
    checked_at: '2026-12-13T06:15:00.000Z',
    ok: true,
    chain_block: 123456,
    cloud_llm: { ok: true, tags_status: 200, ps_status: 200, models_advertised: 3 },
    bazaar: { total: 153, by_host: { 'incentiv.genesis402.com': 50, 'twin.unykorn.org': 3 }, eoa: 103, userop: 1 },
    hosts: [{ origin: 'https://incentiv.genesis402.com', ok: true, health_status: 200, well_known_status: 200, pay402_status: 402, latency_ms: 45 }]
  }));

  const { srv, base } = await startTestServer({ publicOrigin: 'https://incentiv.genesis402.com', statusFile: tmpFile });
  try {
    const jRes = await fetch(`${base}/status.json`);
    assert.equal(jRes.status, 200);
    const j = await jRes.json();
    assert.equal(j.status, 'ok');
    assert.equal(j.guardian.chain_block, 123456);
    assert.equal(j.guardian.bazaar.total, 153);

    const hRes = await fetch(`${base}/status`);
    assert.equal(hRes.status, 200);
    assert.match(hRes.headers.get('content-type') || '', /text\/html/);
    const html = await hRes.text();
    assert.match(html, /ALL SYSTEMS OPERATIONAL/);
    assert.match(html, /123456/);
    assert.match(html, /0x171c7599e1957acfc0c399e8c1f07f5b3df11c9692bed3cb8a46aaaf2199754c/);
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(html), false, 'Institutional status UI must contain zero emojis');
  } finally {
    srv.close();
    try { fs.unlinkSync(tmpFile); } catch {}
  }
});

test('scripts/live-paid-proof.mjs parses cleanly with zero syntax errors', () => {
  execFileSync(process.execPath, ['--check', 'scripts/live-paid-proof.mjs'], {
    cwd: path.resolve('.'),
    stdio: 'pipe'
  });
});
