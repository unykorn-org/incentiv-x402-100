#!/usr/bin/env node
/**
 * 24/7 Incentiv x402 Multi-Host Guardian.
 * Monitors incentiv.genesis402.com, incentiv.digitalgiant.xyz, twin.unykorn.org,
 * the Cloudflare Workers AI loopback proxy, Incentiv RPC block height, and live
 * x402 Bazaar counts, writing atomic JSON telemetry for /status & /status.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const HOSTS = [
  { origin: 'https://incentiv.genesis402.com', probePath: '/incentiv/aa/derive-smart-account', probeBody: { owner: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB' }, a2a: true },
  { origin: 'https://incentiv.digitalgiant.xyz', probePath: '/incentiv/bridge/routes', probeBody: {}, a2a: true },
  { origin: 'https://twin.unykorn.org', probePath: '/v1/chat/completions', probeBody: { messages: [{ role: 'user', content: 'OK' }], max_tokens: 4 }, a2a: false }
];

const RPC_URL = process.env.INCENTIV_RPC_URL || 'https://rpc.incentiv.io';
const FACILITATOR_URL = (process.env.INCENTIV_FACILITATOR_URL || 'https://x402.incentiv.io').replace(/\/+$/, '');
const PROXY_URL = (process.env.CLOUD_LLM_PROXY_URL || 'http://127.0.0.1:11435').replace(/\/+$/, '');
const STATUS_FILE = process.env.GUARDIAN_STATUS_FILE || '/opt/incentiv-x402-100/guardian-status.json';
const INTERVAL_MS = Math.max(30_000, Number(process.env.GUARDIAN_INTERVAL_MS || 300_000));

async function fetchStatus(url, init = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      ...init,
      headers: { 'user-agent': 'unykorn-incentiv-guardian/1.0', ...(init.headers || {}) },
      signal: AbortSignal.timeout(15000)
    });
    return { status: r.status, ms: Date.now() - t0, response: r };
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, error: e?.message || String(e), response: null };
  }
}

async function checkHost(spec) {
  const t0 = Date.now();
  const [h, wk, p402, card, reg] = await Promise.all([
    fetchStatus(`${spec.origin}/health`),
    fetchStatus(`${spec.origin}/.well-known/x402-incentiv`),
    fetchStatus(`${spec.origin}${spec.probePath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(spec.probeBody)
    }),
    spec.a2a ? fetchStatus(`${spec.origin}/.well-known/agent-card.json`) : Promise.resolve({ status: 200 }),
    spec.a2a ? fetchStatus(`${spec.origin}/.well-known/agent-registration.json`) : Promise.resolve({ status: 200 })
  ]);
  const ok = h.status === 200 && wk.status === 200 && p402.status === 402 && card.status === 200 && reg.status === 200;
  return {
    origin: spec.origin,
    ok,
    health_status: h.status,
    well_known_status: wk.status,
    pay402_status: p402.status,
    agent_card_status: card.status,
    erc8004_status: reg.status,
    latency_ms: Date.now() - t0
  };
}

async function checkCloudLlm() {
  const [tags, ps] = await Promise.all([
    fetchStatus(`${PROXY_URL}/api/tags`),
    fetchStatus(`${PROXY_URL}/api/ps`)
  ]);
  let tagsModels = 0;
  if (tags.response && tags.status === 200) {
    const j = await tags.response.json().catch(() => null);
    tagsModels = Array.isArray(j?.models) ? j.models.length : 0;
  }
  return {
    ok: tags.status === 200 && ps.status === 200 && tagsModels > 0,
    tags_status: tags.status,
    ps_status: ps.status,
    models_advertised: tagsModels
  };
}

async function checkChainBlock() {
  const r = await fetchStatus(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })
  });
  if (!r.response || r.status !== 200) return null;
  const j = await r.response.json().catch(() => null);
  return j?.result ? Number(BigInt(j.result)) : null;
}

async function checkBazaar() {
  const items = [];
  for (let offset = 0; offset < 500; offset += 100) {
    const r = await fetchStatus(`${FACILITATOR_URL}/discovery/resources?limit=100&offset=${offset}`);
    if (!r.response || r.status !== 200) return null;
    const j = await r.response.json().catch(() => null);
    if (!j || !Array.isArray(j.items) || j.items.length === 0) break;
    items.push(...j.items);
    if (j.items.length < 100) break;
  }
  const byHost = {};
  let eoa = 0;
  let userop = 0;
  for (const it of items) {
    try {
      const h = new URL(it.resource).host;
      byHost[h] = (byHost[h] || 0) + 1;
    } catch {}
    if (/(twin\.unykorn\.org|incentiv\.genesis402\.com|incentiv\.digitalgiant\.xyz)/.test(String(it.resource || ''))) {
      const schemes = new Set((it.accepts || []).map((a) => a.scheme));
      if (schemes.has('incentiv-eoa-tx')) eoa += 1;
      if (schemes.has('incentiv-userop')) userop += 1;
    }
  }
  return { total: items.length, by_host: byHost, eoa, userop };
}

async function sendTelegramAlert(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID || process.env.TELEGRAM_OPERATOR_CHAT_ID;
  if (!token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(8000)
    });
  } catch {}
}

export async function runCycle(statusFile = STATUS_FILE) {
  const [hosts, cloudLlm, chainBlock, bazaar] = await Promise.all([
    Promise.all(HOSTS.map(checkHost)),
    checkCloudLlm(),
    checkChainBlock(),
    checkBazaar()
  ]);
  const ok = hosts.every((h) => h.ok) && cloudLlm.ok && chainBlock !== null;
  const snapshot = {
    checked_at: new Date().toISOString(),
    ok,
    chain_block: chainBlock,
    cloud_llm: cloudLlm,
    bazaar,
    hosts
  };
  const dir = path.dirname(statusFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${statusFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2));
  fs.renameSync(tmp, statusFile);
  return snapshot;
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const once = process.argv.includes('--once');
  let lastOk = true;
  do {
    try {
      const snap = await runCycle();
      console.log(`[incentiv-guardian] ok=${snap.ok} block=${snap.chain_block} cloudLlm=${snap.cloud_llm.ok} bazaar=${snap.bazaar?.total ?? 'err'}`);
      if (!snap.ok && lastOk) {
        const bad = snap.hosts.filter((h) => !h.ok).map((h) => h.origin).join(', ') || (snap.cloud_llm.ok ? 'rpc' : 'cloud_llm');
        await sendTelegramAlert(`ALERT incentiv-guardian degraded: ${bad}`);
      }
      lastOk = snap.ok;
    } catch (e) {
      console.error(`[incentiv-guardian] error: ${e?.message || e}`);
    }
    if (once) break;
    await delay(INTERVAL_MS);
  } while (true);
}
