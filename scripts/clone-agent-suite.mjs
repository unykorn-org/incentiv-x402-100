#!/usr/bin/env node
/**
 * Cookie-Cutter Hardened x402 + ERC-8004 + ADR-0014 Post-Quantum Agent Cloner.
 *
 * Clones a clean, non-custodial, zero-secret x402 v2 agent service from this reference build with:
 *   1. Run-Before-Settle execution gate (0% post-settlement handler charge risk)
 *   2. Fail-closed deny-listed `payTo` guard + integer-only BigInt atomic settlement math
 *   3. Unified ADR-0014 `sha512-mldsa87-ed25519` (`ML-DSA-87 + Ed25519`) PQ dual-signing (`receipt_pq`, `/receipts/pq-keys`, `/receipts/:id/pq`)
 *   4. Full ERC-8004, A2A, MCP, OpenAPI, and Bazaar discovery surfaces + `/health` code fingerprint
 *   5. Optional out-of-repo facilitator PQ seed (`0600`) + pinned keyset generation (`--gen-pq-keys <secrets-dir>`)
 *
 * Usage:
 *   node scripts/clone-agent-suite.mjs \
 *     --target /path/to/new-agent \
 *     --name my-incentiv-agent \
 *     --pay-to 0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9 \
 *     --origin https://agent.example.org \
 *     --agent-id 95721 \
 *     [--gen-pq-keys /path/to/pq-secrets]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ADDR_RE } from '../src/lib/math.mjs';
import { VAULT_NON_PAYTO_DENYLIST } from '../src/server.mjs';
import { generatePqSeedAndKeys } from '../src/lib/pq-receipts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseCloneArgs(argv) {
  const out = {
    target: null,
    name: 'cloned-x402-pq-agent',
    payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9',
    origin: 'http://127.0.0.1:4021',
    agentId: '95721',
    port: '4021',
    genPqKeysDir: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      i += 1;
      return argv[i];
    };
    if (a === '--target') out.target = next();
    else if (a === '--name') out.name = next();
    else if (a === '--pay-to') out.payTo = next();
    else if (a === '--origin') out.origin = next().replace(/\/+$/, '');
    else if (a === '--agent-id') out.agentId = next();
    else if (a === '--port') out.port = next();
    else if (a === '--gen-pq-keys') out.genPqKeysDir = next();
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (ent.isDirectory()) copyDirRecursive(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

export function cloneAgentSuite(rawOpts) {
  const opts = {
    name: 'cloned-x402-pq-agent',
    payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9',
    origin: 'http://127.0.0.1:4021',
    agentId: '95721',
    port: '4021',
    genPqKeysDir: null,
    ...rawOpts
  };
  if (!opts.target) throw new Error('--target <directory> is required');
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(opts.name)) {
    throw new Error(`Invalid --name "${opts.name}" (alphanumeric, dots, underscores, hyphens only)`);
  }
  if (!ADDR_RE.test(opts.payTo)) {
    throw new Error(`Invalid --pay-to EVM address: ${opts.payTo}`);
  }
  if (VAULT_NON_PAYTO_DENYLIST.has(opts.payTo.toLowerCase())) {
    throw new Error(`Refusing Vault/ERC-8004 owner address isolated from merchant payTo settlement (--pay-to): ${opts.payTo}`);
  }
  if (!/^(0|[1-9]\d{0,29})$/.test(String(opts.agentId))) {
    throw new Error(`Invalid --agent-id: ${opts.agentId}`);
  }
  const targetDir = path.resolve(opts.target);
  if (opts.genPqKeysDir) {
    const secretsDir = path.resolve(opts.genPqKeysDir);
    if (secretsDir.startsWith(targetDir + path.sep) || secretsDir === targetDir) {
      throw new Error('--gen-pq-keys directory must be OUTSIDE --target repository to guarantee zero secrets in git');
    }
    if (fs.existsSync(path.join(secretsDir, 'receipt-pq-seed.json'))) {
      throw new Error(`Refusing to overwrite existing PQ seed file in ${secretsDir}`);
    }
  }
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
    throw new Error(`Target directory already exists and is non-empty: ${targetDir}`);
  }

  fs.mkdirSync(targetDir, { recursive: true });

  // Copy core hardened runtime, catalog, systemd template, and docs (zero secrets, zero local artifacts)
  for (const dirName of ['src', 'catalog', 'deploy']) {
    copyDirRecursive(path.join(ROOT, dirName), path.join(targetDir, dirName));
  }
  for (const fileName of ['LICENSE', '.gitignore']) {
    const srcFile = path.join(ROOT, fileName);
    if (fs.existsSync(srcFile)) fs.copyFileSync(srcFile, path.join(targetDir, fileName));
  }

  const srcPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const clonedPkg = {
    name: opts.name.toLowerCase(),
    version: '1.0.0',
    description: `Hardened non-custodial x402 v2 + ERC-8004 + ADR-0014 Post-Quantum (${opts.name}) agent suite`,
    type: 'module',
    license: srcPkg.license || 'MIT',
    engines: srcPkg.engines,
    scripts: {
      start: 'node src/server.mjs',
      test: 'node --test test/smoke.test.mjs'
    },
    dependencies: srcPkg.dependencies
  };
  fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify(clonedPkg, null, 2) + '\n', 'utf8');

  const smokeTestLines = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';",
    "import { encodeFunctionData, keccak256, parseAbi } from 'viem';",
    "import { createServer, VAULT_NON_PAYTO_DENYLIST } from '../src/server.mjs';",
    "import { CANONICAL_TOKENS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';",
    "import { markerAddress } from '../src/lib/x402-gate.mjs';",
    "import { PQ_SUITE, PQ_TYPE, createPqReceiptEngine, generatePqSeedAndKeys } from '../src/lib/pq-receipts.mjs';",
    '',
    `const PAYTO = '${opts.payTo}';`,
    "const VAULT_ADDR = '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3';",
    '',
    "test('deny-list blocks Vault/ERC-8004 owner address from merchant payTo settlement', () => {",
    '  assert.equal(VAULT_NON_PAYTO_DENYLIST.has(VAULT_ADDR.toLowerCase()), true);',
    '  assert.throws(() => createServer({ payTo: VAULT_ADDR }), /Vault\\/ERC-8004/);',
    '});',
    '',
    "test('/health, /receipts/pq-keys, and Run-Before-Settle 400 charged:false work cleanly', async () => {",
    '  const buyer = privateKeyToAccount(generatePrivateKey());',
    '  const generated = generatePqSeedAndKeys();',
    '  const pqEngine = createPqReceiptEngine({',
    '    enabled: true,',
    '    seedHex: generated.seed_hex,',
    "    env: { RECEIPT_PQ: 'on', RECEIPT_PQ_ALLOW_DEV_KEY: 'on' }",
    '  });',
    '  let settleCalls = 0;',
    '  const srv = createServer({',
    '    payTo: PAYTO,',
    '    useropEnabled: true,',
    '    freePreview: false,',
    '    pqReceipts: pqEngine,',
    '    settleFn: async (payment, req) => {',
    '      settleCalls += 1;',
    '      return {',
    '        ok: true,',
    '        receipt: {',
    '          success: true,',
    '          transaction: keccak256(payment.payload.signedTransaction),',
    '          network: INCENTIV_CHAIN.network,',
    '          payer: buyer.address,',
    '          amount: req.amount',
    '        }',
    '      };',
    '    }',
    '  });',
    "  await new Promise((r) => srv.listen(0, '127.0.0.1', r));",
    '  const base = `http://127.0.0.1:${srv.address().port}`;',
    '  try {',
    '    const healthRes = await fetch(`${base}/health`);',
    '    assert.equal(healthRes.status, 200);',
    '    const health = await healthRes.json();',
    "    assert.equal(health.status, 'ok');",
    "    assert.equal(health.receipt_pq?.status, 'ok');",
    '',
    '    const keysRes = await fetch(`${base}/receipts/pq-keys`);',
    '    assert.equal(keysRes.status, 200);',
    '    const keys = await keysRes.json();',
    '    assert.equal(keys.type, PQ_TYPE);',
    '    assert.equal(keys.suite, PQ_SUITE);',
    '    assert.equal(keys.key_fingerprint, generated.public_keys.key_fingerprint);',
    '',
    "    const epPath = '/incentiv/staking/build-wrap-wcent';",
    "    const c402 = await (await fetch(`${base}${epPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();",
    '    const req = c402.accepts[0];',
    '    const validUntil = Math.floor(Date.now() / 1000) + 90;',
    '    const signedTransaction = await buyer.signTransaction({',
    "      type: 'eip1559',",
    '      chainId: INCENTIV_CHAIN.id,',
    '      to: CANONICAL_TOKENS.USDC.address,',
    '      value: 0n,',
    '      nonce: 0,',
    '      gas: 100000n,',
    '      maxFeePerGas: 10_000_000_000n,',
    '      maxPriorityFeePerGas: 1_000_000_000n,',
    '      data: encodeFunctionData({',
    "        abi: parseAbi(['function transfer(address,uint256)']),",
    "        functionName: 'transfer',",
    '        args: [PAYTO, BigInt(req.amount)]',
    '      }),',
    '      accessList: [{ address: markerAddress(validUntil), storageKeys: [] }]',
    '    });',
    "    const sigHdr = Buffer.from(JSON.stringify({ x402Version: 2, accepted: req, payload: { signedTransaction } })).toString('base64');",
    '',
    '    const badRes = await fetch(`${base}${epPath}`, {',
    "      method: 'POST',",
    "      headers: { 'content-type': 'application/json', 'payment-signature': sigHdr },",
    "      body: '{}'",
    '    });',
    '    assert.equal(badRes.status, 400);',
    '    assert.equal((await badRes.json()).charged, false);',
    '    assert.equal(settleCalls, 0);',
    '',
    '    const okRes = await fetch(`${base}${epPath}`, {',
    "      method: 'POST',",
    "      headers: { 'content-type': 'application/json', 'payment-signature': sigHdr },",
    "      body: JSON.stringify({ amountWei: '1000000000000000000' })",
    '    });',
    '    assert.equal(okRes.status, 200);',
    '    assert.equal(settleCalls, 1);',
    '  } finally {',
    '    srv.close();',
    '  }',
    '});',
    ''
  ];
  fs.mkdirSync(path.join(targetDir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'test', 'smoke.test.mjs'), smokeTestLines.join('\n'), 'utf8');

  const srcLockPath = path.join(ROOT, 'package-lock.json');
  if (fs.existsSync(srcLockPath)) {
    const lock = JSON.parse(fs.readFileSync(srcLockPath, 'utf8'));
    lock.name = clonedPkg.name;
    if (lock.packages && lock.packages['']) {
      lock.packages[''].name = clonedPkg.name;
      lock.packages[''].version = clonedPkg.version;
    }
    fs.writeFileSync(path.join(targetDir, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n', 'utf8');
  }

  let pqGenerated = null;
  if (opts.genPqKeysDir) {
    const secretsDir = path.resolve(opts.genPqKeysDir);
    if (secretsDir.startsWith(targetDir + path.sep) || secretsDir === targetDir) {
      throw new Error('--gen-pq-keys directory must be OUTSIDE --target repository to guarantee zero secrets in git');
    }
    fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    const seedFile = path.join(secretsDir, 'receipt-pq-seed.json');
    const pubFile = path.join(secretsDir, 'pq-keys.json');
    if (fs.existsSync(seedFile)) {
      throw new Error(`Refusing to overwrite existing PQ seed file: ${seedFile}`);
    }
    const generated = generatePqSeedAndKeys();
    fs.writeFileSync(
      seedFile,
      JSON.stringify({ seed_hex: generated.seed_hex, created_at: new Date().toISOString() }, null, 2) + '\n',
      { encoding: 'utf8', mode: 0o600 }
    );
    try { fs.chmodSync(seedFile, 0o600); } catch { /* POSIX mode best-effort */ }
    if (process.platform === 'win32') {
      const user = os.userInfo().username;
      const acct = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user;
      execFileSync('icacls', [
        seedFile,
        '/inheritance:r',
        '/grant:r',
        `${acct}:F`,
        'NT AUTHORITY\\SYSTEM:F',
        'BUILTIN\\Administrators:F'
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
    }
    fs.writeFileSync(pubFile, JSON.stringify(generated.public_keys, null, 2) + '\n', { encoding: 'utf8', mode: 0o644 });
    pqGenerated = {
      seed_file: seedFile,
      public_keys_file: pubFile,
      key_fingerprint: generated.public_keys.key_fingerprint
    };
  }

  const envLines = [
    `# ${opts.name} — Hardened x402 + ERC-8004 + ADR-0014 PQ Configuration`,
    `PORT=${opts.port}`,
    `PUBLIC_ORIGIN=${opts.origin}`,
    `INCENTIV_PAYTO=${opts.payTo}`,
    'INCENTIV_USEROP_ENABLED=true',
    `ERC8004_AGENT_ID=${opts.agentId}`,
    'ERC8004_REGISTRY=eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
    'INCENTIV_RPC_URL=https://rpc.incentiv.io',
    'INCENTIV_BUNDLER_URL=https://bundler.incentiv.io',
    'INCENTIV_FACILITATOR_URL=https://x402.incentiv.io',
    'INCENTIV_EXPLORER_URL=https://explorer.incentiv.io/api/v2',
    'X402_FREE_PREVIEW=false',
    '',
    '# ADR-0014 Post-Quantum Dual-Signed Receipts (sha512-mldsa87-ed25519)',
    `RECEIPT_PQ=${pqGenerated ? 'on' : 'off'}`,
    `RECEIPT_PQ_SEED_FILE=${pqGenerated ? pqGenerated.seed_file : '/etc/' + opts.name.toLowerCase() + '/pq/receipt-pq-seed.json'}`,
    `RECEIPT_PQ_PUBLIC_KEYS_FILE=${pqGenerated ? pqGenerated.public_keys_file : '/etc/' + opts.name.toLowerCase() + '/pq/pq-keys.json'}`,
    `RECEIPT_PQ_STORE=/var/lib/${opts.name.toLowerCase()}/receipt-pq.jsonl`,
    ''
  ];
  fs.writeFileSync(path.join(targetDir, '.env.example'), envLines.join('\n'), 'utf8');

  // Update cloned systemd service template with the clone's name, origin, port, payTo, and PQ variables
  const unitPath = path.join(targetDir, 'deploy', 'systemd', 'incentiv-x402-100.service');
  if (fs.existsSync(unitPath)) {
    const unit = [
      '[Unit]',
      `Description=${opts.name} — Non-Custodial x402 + ERC-8004 + PQ API Suite (${opts.origin})`,
      'After=network-online.target',
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=simple',
      'User=ubuntu',
      `WorkingDirectory=/opt/${opts.name.toLowerCase()}`,
      'Environment=NODE_ENV=production',
      `Environment=PORT=${opts.port}`,
      `Environment=INCENTIV_PAYTO=${opts.payTo}`,
      'Environment=INCENTIV_USEROP_ENABLED=true',
      'Environment=X402_FREE_PREVIEW=false',
      `Environment=PUBLIC_ORIGIN=${opts.origin}`,
      `Environment=ERC8004_AGENT_ID=${opts.agentId}`,
      'Environment=RECEIPT_PQ=on',
      `Environment=RECEIPT_PQ_SEED_FILE=/etc/${opts.name.toLowerCase()}/pq/receipt-pq-seed.json`,
      `Environment=RECEIPT_PQ_PUBLIC_KEYS_FILE=/etc/${opts.name.toLowerCase()}/pq/pq-keys.json`,
      `Environment=RECEIPT_PQ_STORE=/var/lib/${opts.name.toLowerCase()}/receipt-pq.jsonl`,
      `ExecStart=/usr/bin/node /opt/${opts.name.toLowerCase()}/src/server.mjs`,
      'Restart=always',
      'RestartSec=3',
      'NoNewPrivileges=true',
      'PrivateTmp=true',
      'ProtectSystem=strict',
      'ProtectHome=true',
      `ReadWritePaths=/var/lib/${opts.name.toLowerCase()}`,
      '',
      '[Install]',
      'WantedBy=multi-user.target',
      ''
    ].join('\n');
    fs.writeFileSync(path.join(targetDir, 'deploy', 'systemd', `${opts.name.toLowerCase()}.service`), unit, 'utf8');
  }

  return {
    ok: true,
    target: targetDir,
    name: opts.name.toLowerCase(),
    payTo: opts.payTo,
    origin: opts.origin,
    agentId: String(opts.agentId),
    pq: pqGenerated
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const args = parseCloneArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/clone-agent-suite.mjs --target <dir> [--name <slug>] [--pay-to <0x...>] [--origin <url>] [--agent-id <id>] [--gen-pq-keys <outside-dir>]');
    process.exit(0);
  }
  const res = cloneAgentSuite(args);
  console.log(JSON.stringify(res, null, 2));
}
