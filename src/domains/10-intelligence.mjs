import { encodeFunctionData, getAddress, keccak256 } from 'viem';
import { ABIS, CANONICAL_TOKENS, CONTRACTS, DEX_POOLS, FINANT_RESERVES, INCENTIV_CHAIN, TRANSFER_GATE_REASONS } from '../registry/mainnet.mjs';
import { bundlerRpc, explorerGet, facilitatorGet, incentivClient, readContractSafe, remoteClient, wrapResult, ZERO32, ZERO_ADDR } from '../lib/clients.mjs';
import { formatAtomic, mulDiv, optInt, parseDecimalToAtomic, parseUint, reqAddress, reqHash32, reqString, sameAddr, ValidationError } from '../lib/math.mjs';
import { decodeUserOpCalldata } from '../lib/x402-gate.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `ai-${slug}`,
  domain: 'chain-intelligence',
  method: 'POST',
  path: `/incentiv/ai/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'intelligence', 'agents', slug],
  inputSchema,
  exampleInput,
  handler
});

async function optionalLlmSummary(promptText) {
  const llmUrl = process.env.GENESIS402_LLM_URL;
  if (!llmUrl) return { llm_used: false, summary: null };
  try {
    const r = await fetch(llmUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen2.5:7b', messages: [{ role: 'user', content: promptText }], max_tokens: 180 }),
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return { llm_used: false, summary: null };
    const j = await r.json();
    const content = j?.choices?.[0]?.message?.content || j?.output || null;
    return { llm_used: Boolean(content), summary: content };
  } catch {
    return { llm_used: false, summary: null };
  }
}

const SAMPLE_ADDR = '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB';

export const endpoints = [
  ep(
    'portfolio-brief',
    'AI Portfolio & Account Readiness Brief',
    'Synthesizes live CENT, USDC, smart-account derivation, staking positions, and TransferGate status for an address.',
    '5000',
    { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] },
    { address: SAMPLE_ADDR },
    async (p) => {
      const addr = getAddress(reqAddress(p, 'address'));
      const [cent, usdc, sa, stakeCount, bl] = await Promise.all([
        incentivClient.getBalance({ address: addr }),
        readContractSafe(incentivClient, { address: CANONICAL_TOKENS.USDC.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [addr] }),
        readContractSafe(incentivClient, { address: CONTRACTS.accountFactory.address, abi: ABIS.accountFactory, functionName: 'getAddress', args: [addr, [ZERO32, ZERO32], 0n] }),
        readContractSafe(incentivClient, { address: CONTRACTS.stakingRewardsProxy.address, abi: ABIS.stakingRewards, functionName: 'positionCount', args: [addr] }),
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [addr] })
      ]);
      const saUsdc = await readContractSafe(incentivClient, { address: CANONICAL_TOKENS.USDC.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [sa] });
      const deterministic = `Address ${addr} holds ${formatAtomic(cent, 18, 4)} CENT and ${formatAtomic(usdc, 6, 4)} USDC; smart account ${getAddress(sa)} holds ${formatAtomic(saUsdc, 6, 4)} USDC; staking positions: ${stakeCount}; TransferGate blacklisted: ${Boolean(bl)}.`;
      const llm = await optionalLlmSummary(`Summarize concisely in 2 sentences: ${deterministic}`);
      return wrapResult('ai-portfolio-brief', { address: addr }, {
        address: addr,
        smart_account: getAddress(sa),
        cent: formatAtomic(cent, 18, 6),
        usdc: formatAtomic(usdc, 6, 6),
        smart_account_usdc: formatAtomic(saUsdc, 6, 6),
        staking_positions: stakeCount.toString(),
        blacklisted: Boolean(bl),
        brief: llm.summary || deterministic,
        llm_used: llm.llm_used
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'userop-debugger',
    'AI UserOperation Pre-Flight Debugger',
    'Diagnoses an unsigned/failed UserOperation against live EntryPoint nonce, smart-account deployment, paymaster deposit, and canonical executeBatch rules.',
    '5000',
    { type: 'object', properties: { userOperation: { type: 'object' } }, required: ['userOperation'] },
    { userOperation: { sender: '0xa25adE464ad001faddfBF38EA3ba668177Beda9b', nonce: '0x0', callData: '0x' } },
    async (p) => {
      const op = p.userOperation;
      if (!op || typeof op !== 'object') throw new ValidationError('params.userOperation is required');
      const sender = getAddress(reqAddress(op, 'sender'));
      const [code, epNonce, pmDeposit] = await Promise.all([
        incentivClient.getCode({ address: sender }),
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'getNonce', args: [sender, 0n] }),
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'getDeposit' })
      ]);
      const findings = [];
      const deployed = Boolean(code && code !== '0x');
      if (!deployed && !op.factory) findings.push({ severity: 'critical', issue: 'sender_not_deployed_and_missing_factory' });
      if (op.nonce !== undefined && BigInt(op.nonce) < epNonce) findings.push({ severity: 'high', issue: 'nonce_behind_entrypoint_key0', expected_min: epNonce.toString() });
      if (pmDeposit === 0n) findings.push({ severity: 'critical', issue: 'paymaster_deposit_empty' });
      try {
        if (op.callData && op.callData !== '0x') decodeUserOpCalldata(op.callData);
        else findings.push({ severity: 'medium', issue: 'empty_callData' });
      } catch (e) {
        findings.push({ severity: 'high', issue: 'non_canonical_executeBatch', detail: String(e.message) });
      }
      return wrapResult('ai-userop-debugger', { sender }, {
        sender,
        deployed,
        entrypoint_nonce_key0: epNonce.toString(),
        findings_count: findings.length,
        findings,
        verdict: findings.length === 0 ? 'NO_STRUCTURAL_BLOCKERS_FOUND' : 'ISSUES_DETECTED'
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'transfergate-explainer',
    'AI TransferGate Compliance Explainer',
    'Runs live TransferGate.checkApproval + globalBlacklist and generates remediation guidance for any non-approved status.',
    '4000',
    { type: 'object', properties: { to: { type: 'string' }, amountAtomic: { type: 'string' }, token: { type: 'string' } }, required: ['to', 'amountAtomic'] },
    { to: '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3', amountAtomic: '2000', token: 'USDC' },
    async (p) => {
      const to = getAddress(reqAddress(p, 'to'));
      const amt = parseUint(p.amountAtomic, 'amountAtomic');
      const tokenAddr = CANONICAL_TOKENS[String(p.token || 'USDC').toUpperCase()]?.address || CANONICAL_TOKENS.USDC.address;
      const data = encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [to, amt] });
      const [bl, res] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [to] }),
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'checkApproval', args: [tokenAddr, 0n, data] })
      ]);
      const reason = TRANSFER_GATE_REASONS[Number(res.reject)] || 'UNKNOWN';
      const guidance = {
        APPROVED: 'Transfer is pre-approved by TransferGate and will execute normally.',
        PENDING: 'TransferGate flagged PENDING; funds would enter escrow pending compliance approval.',
        GLOBAL_BLACKLIST: 'Recipient or sender is on TransferGate globalBlacklist; do not broadcast.',
        INCOMING_BLACKLIST: 'Recipient is on token incoming blacklist.',
        INCOMING_WHITELIST: 'Token requires recipient whitelist approval.',
        OUTGOING_BLACKLIST: 'Sender is on token outgoing blacklist.',
        OUTGOING_WHITELIST: 'Token requires sender whitelist approval.'
      }[reason] || 'Unknown TransferGate state.';
      return wrapResult('ai-transfergate-explainer', { to, amountAtomic: amt.toString() }, {
        reason,
        global_blacklist: Boolean(bl),
        guidance
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'swap-advisor',
    'AI DEX Swap Route & Slippage Advisor',
    'Queries live QuoterV3 on Incentiv, calculates price impact in basis points, and recommends slippage tolerance.',
    '4000',
    { type: 'object', properties: { tokenIn: { type: 'string' }, tokenOut: { type: 'string' }, amountInAtomic: { type: 'string' } }, required: ['amountInAtomic'] },
    { tokenIn: 'USDC', tokenOut: 'WCENT', amountInAtomic: '1000000' },
    async (p) => {
      const tin = CANONICAL_TOKENS[String(p.tokenIn || 'USDC').toUpperCase()] || CANONICAL_TOKENS.USDC;
      const tout = CANONICAL_TOKENS[String(p.tokenOut || 'WCENT').toUpperCase()] || CANONICAL_TOKENS.WCENT;
      const amtIn = parseUint(p.amountInAtomic, 'amountInAtomic');
      const refIn = amtIn >= 100n ? amtIn / 100n : 1n;
      const [qRef, qFull] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.quoterV3.address, abi: ABIS.quoter, functionName: 'quoteExactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: refIn, fee: 3000, sqrtPriceLimitX96: 0n }] }),
        readContractSafe(incentivClient, { address: CONTRACTS.quoterV3.address, abi: ABIS.quoter, functionName: 'quoteExactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: amtIn, fee: 3000, sqrtPriceLimitX96: 0n }] })
      ]);
      const linear = mulDiv(qRef[0], amtIn, refIn);
      const impactBps = linear > 0n && linear > qFull[0] ? mulDiv(linear - qFull[0], 10000n, linear) : 0n;
      const recSlippage = impactBps + 100n;
      return wrapResult('ai-swap-advisor', { tokenIn: tin.symbol, tokenOut: tout.symbol, amountInAtomic: amtIn.toString() }, {
        quoted_out: formatAtomic(qFull[0], tout.decimals, Math.min(tout.decimals, 6)),
        price_impact_bps: impactBps.toString(),
        recommended_slippage_bps: recSlippage.toString(),
        min_out_at_recommended_slippage: formatAtomic(mulDiv(qFull[0], 10000n - recSlippage, 10000n), tout.decimals, Math.min(tout.decimals, 6)),
        advice: impactBps > 300n ? 'High price impact detected; consider splitting into smaller clips.' : 'Pool liquidity supports single-clip execution within 1% + impact buffer.'
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.quoterV3.address }]);
    }
  ),

  ep(
    'bridge-planner',
    'AI Cross-Chain Hyperlane Bridge Execution Planner',
    'Checks live Base USDC balance, allowance, and Hyperlane ETH gas quote to output an actionable bridge-in plan to Incentiv.',
    '5000',
    { type: 'object', properties: { owner: { type: 'string' }, amountUsdc: { type: 'string' } }, required: ['owner'] },
    { owner: SAMPLE_ADDR, amountUsdc: '3.00' },
    async (p) => {
      const owner = getAddress(reqAddress(p, 'owner'));
      const amt = parseDecimalToAtomic(p.amountUsdc || '3.00', 6, 'amountUsdc');
      const { client } = remoteClient('base');
      const baseRouter = '0xBBDE7EFB7a1AB3ED9122a14b33dC5C07D982367E';
      const baseUsdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
      const recipient32 = '0x' + '0'.repeat(24) + owner.slice(2).toLowerCase();
      const [bal, allowance, eth, quotes] = await Promise.all([
        readContractSafe(client, { address: baseUsdc, abi: ABIS.erc20, functionName: 'balanceOf', args: [owner] }),
        readContractSafe(client, { address: baseUsdc, abi: ABIS.erc20, functionName: 'allowance', args: [owner, baseRouter] }),
        client.getBalance({ address: owner }),
        readContractSafe(client, { address: baseRouter, abi: ABIS.hyperlaneRouter, functionName: 'quoteTransferRemote', args: [INCENTIV_CHAIN.id, recipient32, amt] })
      ]);
      const feeWei = quotes.filter((q) => sameAddr(q.token, ZERO_ADDR)).reduce((a, q) => a + q.amount, 0n);
      const needsApprove = allowance < amt;
      return wrapResult('ai-bridge-planner', { owner, amountUsdc: formatAtomic(amt, 6, 6) }, {
        owner,
        base_usdc_balance: formatAtomic(bal, 6, 6),
        base_eth_balance: formatAtomic(eth, 18, 6),
        hyperlane_eth_fee: formatAtomic(feeWei, 18, 6),
        needs_erc20_approve: needsApprove,
        ready_to_bridge: bal >= amt && eth > feeWei,
        plan_steps: [
          needsApprove ? `1. Approve ${formatAtomic(amt, 6, 6)} Base USDC to ${baseRouter}` : '1. Allowance sufficient (skip approve)',
          `2. Call transferRemote(24101, ${owner}, ${amt}) with ${formatAtomic(feeWei, 18, 6)} ETH`,
          '3. Track arrival on Incentiv USDC (0x16e43840d8D79896A389a3De85aB0B0210C05685)'
        ]
      }, [{ kind: 'rpc', url: 'https://mainnet.base.org' }]);
    }
  ),

  ep(
    'staking-advisor',
    'AI CENT Staking Yield & Lockup Advisor',
    'Queries live StakingRewards bonusFor() across Flexible, 6-Month, and 12-Month plans for a CENT stake amount and checks bonusReserveAvailable.',
    '4000',
    { type: 'object', properties: { amountCent: { type: 'string' } }, required: ['amountCent'] },
    { amountCent: '1000' },
    async (p) => {
      const amtWei = parseDecimalToAtomic(p.amountCent, 18, 'amountCent');
      const proxy = CONTRACTS.stakingRewardsProxy.address;
      const [reserve, paused, b0, b1, b2] = await Promise.all([
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusReserveAvailable' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'paused' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusFor', args: [amtWei, 0] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusFor', args: [amtWei, 1] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusFor', args: [amtWei, 2] })
      ]);
      return wrapResult('ai-staking-advisor', { amountCent: p.amountCent }, {
        contract_paused: Boolean(paused),
        bonus_reserve_cent: formatAtomic(reserve, 18, 6),
        projections: [
          { plan: 'Flexible', bonus_cent: formatAtomic(b0, 18, 6), reserve_covers_bonus: reserve >= b0 },
          { plan: '6-Month', bonus_cent: formatAtomic(b1, 18, 6), reserve_covers_bonus: reserve >= b1 },
          { plan: '12-Month', bonus_cent: formatAtomic(b2, 18, 6), reserve_covers_bonus: reserve >= b2 }
        ]
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: proxy }]);
    }
  ),

  ep(
    'tx-explainer',
    'AI Transaction Audit & Summary',
    'Fetches a live Incentiv transaction + receipt and explains its status, gas spent in CENT, and value movement.',
    '4000',
    { type: 'object', properties: { txHash: { type: 'string' } }, required: ['txHash'] },
    { txHash: '0xd57eb21a4012bb7a23a74bb87cdb64931f90bfa6b79c5d616b27442b0009c17b' },
    async (p) => {
      const hash = reqHash32(p, 'txHash');
      const [tx, rc] = await Promise.all([
        incentivClient.getTransaction({ hash }),
        incentivClient.getTransactionReceipt({ hash })
      ]);
      const feeWei = rc.gasUsed * rc.effectiveGasPrice;
      const summary = `Transaction ${hash} ${rc.status === 'success' ? 'succeeded' : 'reverted'} in block ${rc.blockNumber} from ${tx.from} to ${tx.to || 'contract creation'}, emitting ${rc.logs.length} log(s) and spending ${formatAtomic(feeWei, 18, 6)} CENT in gas.`;
      const llm = await optionalLlmSummary(summary);
      return wrapResult('ai-tx-explainer', { txHash: hash }, {
        status: rc.status,
        block_number: rc.blockNumber.toString(),
        gas_cost_cent: formatAtomic(feeWei, 18, 6),
        logs_count: rc.logs.length,
        explanation: llm.summary || summary,
        llm_used: llm.llm_used
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'mcp-policy-reviewer',
    'AI Security Review for incentiv-mcp Policy',
    'Audits an incentiv-mcp policy JSON for overly permissive spend caps, missing expiration, untrusted RPC origins, or key leaks.',
    '3000',
    { type: 'object', properties: { policy: { type: 'object' } }, required: ['policy'] },
    { policy: { trustedRpcOrigins: ['https://rpc.incentiv.io'], limits: { perCallUsdcAtomic: '10000' } } },
    async (p) => {
      const pol = p.policy;
      if (!pol || typeof pol !== 'object') throw new ValidationError('params.policy object is required');
      const findings = [];
      if (!pol.expiresAt) findings.push({ severity: 'high', check: 'expiresAt', note: 'Add a finite ISO-8601 expiresAt deadline.' });
      if (!Array.isArray(pol.trustedRpcOrigins) || !pol.trustedRpcOrigins.includes('https://rpc.incentiv.io')) {
        findings.push({ severity: 'medium', check: 'trustedRpcOrigins', note: 'Pin https://rpc.incentiv.io explicitly.' });
      }
      if (!pol.limits || !pol.limits.dailyUsdcAtomic) {
        findings.push({ severity: 'high', check: 'dailyCap', note: 'Define an explicit integer dailyUsdcAtomic ceiling.' });
      }
      if (/privateKey|mnemonic|secret/i.test(JSON.stringify(pol))) {
        findings.push({ severity: 'critical', check: 'secretHygiene', note: 'Remove secret-like keys from policy JSON.' });
      }
      return wrapResult('ai-mcp-policy-reviewer', {}, {
        score_100: Math.max(0, 100 - findings.length * 20),
        findings_count: findings.length,
        findings
      }, [{ kind: 'spec', ref: 'IncentivNetwork/incentiv-mcp' }]);
    }
  ),

  ep(
    'x402-integration-gen',
    'Generate Ready-to-Run Incentiv x402 Server Snippet',
    'Generates turnkey Express/Node x402 server configuration and /.well-known/x402-incentiv JSON for an Incentiv merchant.',
    '3000',
    { type: 'object', properties: { payTo: { type: 'string' }, routePath: { type: 'string' }, priceUsd: { type: 'string' }, includeUserOp: { type: 'boolean' } }, required: ['payTo'] },
    { payTo: '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3', routePath: '/api/infer', priceUsd: '0.005', includeUserOp: true },
    async (p) => {
      const payTo = getAddress(reqAddress(p, 'payTo'));
      const routePath = reqString(p, 'routePath', { defaultVal: '/api/infer' });
      const priceAtomic = parseDecimalToAtomic(p.priceUsd || '0.005', 6, 'priceUsd');
      const includeUserOp = p.includeUserOp !== false;
      const wellKnown = { network: INCENTIV_CHAIN.network, payTo: [payTo] };
      const schemes = includeUserOp ? ['incentiv-eoa-tx', 'incentiv-userop'] : ['incentiv-eoa-tx'];
      const snippet = [
        `// x402 Incentiv Merchant Config (eip155:24101)`,
        `const ACCEPTS = ${JSON.stringify(schemes.map((s) => ({
          scheme: s,
          network: INCENTIV_CHAIN.network,
          asset: CANONICAL_TOKENS.USDC.address,
          amount: priceAtomic.toString(),
          payTo,
          maxTimeoutSeconds: 120,
          extra: s === 'incentiv-userop' ? { entryPoint: CONTRACTS.entryPoint.address } : {}
        })), null, 2)};`,
        `// Route: POST ${routePath} -> Facilitator: ${INCENTIV_CHAIN.facilitatorUrl}`
      ].join('\n');
      return wrapResult('ai-x402-integration-gen', { payTo, routePath, includeUserOp }, {
        well_known_x402_incentiv: wellKnown,
        snippet
      }, [{ kind: 'spec', ref: 'IncentivNetwork/incentiv-x402-public' }]);
    }
  ),

  ep(
    'ecosystem-snapshot',
    'Executive Incentiv Mainnet Ecosystem Snapshot',
    'Aggregates live Blockscout stats, live CENT/USD DEX price, live Paymaster deposit, live Staking TVL, live Finant reserves, and live x402 Bazaar count into one snapshot.',
    '10000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const [stats, fac, disc, pmDep, wcentStaked, qUsdc, usdcSupply] = await Promise.all([
        explorerGet('/stats'),
        facilitatorGet('/health'),
        facilitatorGet('/discovery/resources?limit=50'),
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'getDeposit' }),
        readContractSafe(incentivClient, { address: CONTRACTS.wcent.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [CONTRACTS.stakingRewardsProxy.address] }),
        readContractSafe(incentivClient, { address: CONTRACTS.quoterV3.address, abi: ABIS.quoter, functionName: 'quoteExactInputSingle', args: [{ tokenIn: CANONICAL_TOKENS.USDC.address, tokenOut: CONTRACTS.wcent.address, amountIn: 1_000_000n, fee: 3000, sqrtPriceLimitX96: 0n }] }),
        readContractSafe(incentivClient, { address: CANONICAL_TOKENS.USDC.address, abi: ABIS.erc20, functionName: 'totalSupply' })
      ]);
      const microUsdPerCent = qUsdc[0] > 0n ? (1_000_000n * (10n ** 18n)) / qUsdc[0] : 0n;
      return wrapResult('ai-ecosystem-snapshot', {}, {
        chain: {
          total_blocks: stats.data.total_blocks,
          total_transactions: stats.data.total_transactions,
          total_addresses: stats.data.total_addresses,
          average_block_time_ms: stats.data.average_block_time
        },
        economics: {
          bridged_usdc_supply: formatAtomic(usdcSupply, 6, 2),
          wcent_per_1_usdc: formatAtomic(qUsdc[0], 18, 4),
          usd_per_cent: formatAtomic(microUsdPerCent, 6, 6),
          staking_tvl_cent: formatAtomic(wcentStaked, 18, 2),
          paymaster_deposit_cent: formatAtomic(pmDep, 18, 2)
        },
        x402: {
          facilitator_status: fac.json?.status || 'unknown',
          bazaar_listings_count: Array.isArray(disc.json?.items) ? disc.json.items.length : 0
        }
      }, [{ kind: 'explorer', url: stats.url }, { kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }, { kind: 'facilitator', url: fac.url }]);
    }
  )
];
