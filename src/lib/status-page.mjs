import fs from 'node:fs';

export const DEFAULT_STATUS_FILE = '/opt/incentiv-x402-100/guardian-status.json';

export const VERIFIED_PROOFS = Object.freeze([
  {
    label: 'Genesis402 LLM Chat Completions (incentiv-eoa-tx, 0.002000 USDC)',
    url: 'https://twin.unykorn.org/v1/chat/completions',
    txHash: '0x171c7599e1957acfc0c399e8c1f07f5b3df11c9692bed3cb8a46aaaf2199754c',
    explorerUrl: 'https://explorer.incentiv.io/tx/0x171c7599e1957acfc0c399e8c1f07f5b3df11c9692bed3cb8a46aaaf2199754c'
  },
  {
    label: 'Smart Account Gasless Settlement (incentiv-userop USDC Paymaster, 0.026000 USDC gas)',
    url: 'https://incentiv.genesis402.com/incentiv/aa/derive-smart-account',
    txHash: '0x0ce403cbb112c3fac353039ca7dfa44d3328539732893651ad435f808a561395',
    explorerUrl: 'https://explorer.incentiv.io/tx/0x0ce403cbb112c3fac353039ca7dfa44d3328539732893651ad435f808a561395'
  }
]);

export function readGuardianStatus(statusFile = DEFAULT_STATUS_FILE) {
  try {
    const raw = fs.readFileSync(statusFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Missing or unreadable guardian file must fail-safe to null rather than mock data.
  }
  return null;
}

function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderStatusHtml(payload) {
  const g = payload.guardian;
  const bazaar = g?.bazaar || null;
  const hosts = Array.isArray(g?.hosts) ? g.hosts : [];
  const cloudLlm = g?.cloud_llm || null;
  const overall = !g
    ? 'LIVE (AWAITING GUARDIAN SNAPSHOT)'
    : g.ok
      ? 'ALL SYSTEMS OPERATIONAL'
      : 'DEGRADED — CHECK HOSTS';

  const hostRows = hosts.length
    ? hosts
        .map((h) => `<tr>
          <td><code>${escapeHtml(h.origin)}</code></td>
          <td>${h.ok ? '<span class="badge ok">PASS</span>' : '<span class="badge warn">ALERT</span>'}</td>
          <td>${escapeHtml(h.health_status ?? 'n/a')}</td>
          <td>${escapeHtml(h.well_known_status ?? 'n/a')}</td>
          <td>${escapeHtml(h.pay402_status ?? 'n/a')}</td>
          <td>${escapeHtml(h.latency_ms ?? 'n/a')} ms</td>
        </tr>`)
        .join('')
    : `<tr><td colspan="6" class="muted">No guardian snapshot written yet at <code>${escapeHtml(payload.status_file)}</code>.</td></tr>`;

  const bazaarRows = bazaar && bazaar.by_host
    ? Object.entries(bazaar.by_host)
        .map(([host, count]) => `<tr><td><code>${escapeHtml(host)}</code></td><td>${escapeHtml(count)}</td></tr>`)
        .join('')
    : '<tr><td colspan="2" class="muted">Awaiting guardian Bazaar poll.</td></tr>';

  const proofRows = VERIFIED_PROOFS.map((p) => `<li>
    <strong>${escapeHtml(p.label)}</strong><br>
    <code>${escapeHtml(p.url)}</code> &middot;
    <a href="${escapeHtml(p.explorerUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.txHash)}</a>
  </li>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(payload.service)} | Live Incentiv x402 Status</title>
<style>
  :root {
    --bg: #f6f7f9;
    --glass: rgba(255, 255, 255, 0.82);
    --border: rgba(18, 24, 38, 0.12);
    --text: #0f172a;
    --muted: #475569;
    --accent: #0f4c81;
    --ok-bg: #dcfce7;
    --ok-fg: #14532d;
    --warn-bg: #fee2e2;
    --warn-fg: #7f1d1d;
  }
  [data-theme="dark"] {
    --bg: #0b0d12;
    --glass: rgba(20, 24, 33, 0.88);
    --border: rgba(212, 163, 115, 0.22);
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #d97706;
    --ok-bg: rgba(22, 101, 52, 0.35);
    --ok-fg: #86efac;
    --warn-bg: rgba(127, 29, 29, 0.45);
    --warn-fg: #fca5a5;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  .wrap { max-width: 1060px; margin: 0 auto; padding: 28px 20px 56px; }
  header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 24px; }
  h1 { margin: 0; font-size: 1.45rem; letter-spacing: -0.02em; }
  .sub { color: var(--muted); font-size: 0.9rem; margin-top: 4px; }
  .btn {
    border: 1px solid var(--border); background: var(--glass); color: var(--text);
    padding: 8px 14px; border-radius: 8px; cursor: pointer; font-size: 0.85rem; font-weight: 600;
  }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-bottom: 22px; }
  .card {
    background: var(--glass); border: 1px solid var(--border); border-radius: 12px;
    padding: 16px; backdrop-filter: blur(12px);
  }
  .k { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .v { font-size: 1.25rem; font-weight: 700; margin-top: 6px; word-break: break-all; }
  .v.sm { font-size: 0.92rem; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  section { margin-bottom: 22px; }
  h2 { font-size: 1rem; margin: 0 0 10px; letter-spacing: -0.01em; }
  table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
  th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--border); }
  th { color: var(--muted); font-weight: 600; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.05em; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.75rem; font-weight: 700; }
  .badge.ok { background: var(--ok-bg); color: var(--ok-fg); }
  .badge.warn { background: var(--warn-bg); color: var(--warn-fg); }
  .muted { color: var(--muted); }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.84em; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  ul { margin: 0; padding-left: 18px; }
  li { margin-bottom: 10px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>UnyKorn x Genesis402 — Incentiv Mainnet Production Status</h1>
      <div class="sub">Non-Custodial Rail Infrastructure &middot; Network <code>${escapeHtml(payload.network)}</code> &middot; ERC-8004 <code>#${escapeHtml(payload.erc8004_agent_id || '95721')}</code></div>
    </div>
    <div>
      <button class="btn" id="themeBtn" type="button">Toggle Theme</button>
    </div>
  </header>

  <div class="grid">
    <div class="card">
      <div class="k">System Status</div>
      <div class="v">${escapeHtml(overall)}</div>
    </div>
    <div class="card">
      <div class="k">Incentiv Block Height</div>
      <div class="v">${escapeHtml(g?.chain_block ?? 'awaiting poll')}</div>
    </div>
    <div class="card">
      <div class="k">Bazaar Total / Schemes</div>
      <div class="v">${bazaar ? `${escapeHtml(bazaar.total)} (${escapeHtml(bazaar.eoa)} EOA / ${escapeHtml(bazaar.userop)} UserOp)` : 'awaiting poll'}</div>
    </div>
    <div class="card">
      <div class="k">Cloud LLM Proxy</div>
      <div class="v">${cloudLlm ? (cloudLlm.ok ? 'READY (CLOUD EDGE)' : 'ALERT') : 'awaiting poll'}</div>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <div class="k">Host Origin</div>
      <div class="v sm">${escapeHtml(payload.public_origin)}</div>
    </div>
    <div class="card">
      <div class="k">Settlement payTo</div>
      <div class="v sm">${escapeHtml(payload.payTo)}</div>
    </div>
    <div class="card">
      <div class="k">Last Guardian Poll (UTC)</div>
      <div class="v sm">${escapeHtml(g?.checked_at || 'not yet recorded')}</div>
    </div>
  </div>

  <section class="card">
    <h2>Production Endpoint Hosts</h2>
    <table>
      <thead><tr><th>Origin</th><th>Status</th><th>/health</th><th>x402-incentiv</th><th>402 Gate</th><th>Latency</th></tr></thead>
      <tbody>${hostRows}</tbody>
    </table>
  </section>

  <section class="card">
    <h2>Live Incentiv Bazaar Indexing (x402.incentiv.io)</h2>
    <table>
      <thead><tr><th>Indexed Host</th><th>Resources</th></tr></thead>
      <tbody>${bazaarRows}</tbody>
    </table>
  </section>

  <section class="card">
    <h2>Verified On-Chain Mainnet Settlement Proofs</h2>
    <ul>${proofRows}</ul>
  </section>

  <div class="sub">
    JSON telemetry: <a href="/status.json"><code>/status.json</code></a> &middot;
    Discovery: <a href="/.well-known/x402-incentiv"><code>/.well-known/x402-incentiv</code></a> &middot;
    A2A Card: <a href="/.well-known/agent-card.json"><code>/.well-known/agent-card.json</code></a>
  </div>
</div>
<script>
  const root = document.documentElement;
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    root.setAttribute('data-theme', 'dark');
  }
  document.getElementById('themeBtn').addEventListener('click', () => {
    root.setAttribute('data-theme', root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });
</script>
</body>
</html>`;
}
