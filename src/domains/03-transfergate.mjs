import { encodeFunctionData, getAddress, keccak256 } from 'viem';
import { ABIS, BRIDGE_ROUTES, CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN, TRANSFER_GATE_REASONS } from '../registry/mainnet.mjs';
import { incentivClient, readContractSafe, resolveToken, wrapResult } from '../lib/clients.mjs';
import { parseUint, reqAddress, reqHex, reqString, ValidationError } from '../lib/math.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `gate-${slug}`,
  domain: 'transfer-gate',
  method: 'POST',
  path: `/incentiv/gate/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'transfer-gate', 'compliance', slug],
  inputSchema,
  exampleInput,
  handler
});

async function runCheckApproval(target, value, data) {
  const res = await readContractSafe(incentivClient, {
    address: CONTRACTS.transferGate.address,
    abi: ABIS.transferGate,
    functionName: 'checkApproval',
    args: [getAddress(target), value, data]
  }, 'TransferGate.checkApproval');
  const code = Number(res.reject);
  return {
    approved: code === 0,
    reject_code: code,
    reason: TRANSFER_GATE_REASONS[code] || `UNKNOWN_${code}`,
    token_address: res.tokenAddress,
    token_amount: res.tokenAmount.toString(),
    token_from: res.tokenFrom,
    token_recipient: res.tokenRecipient
  };
}

const SAMPLE_ADDR = '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB';
const SAMPLE_PAYTO = '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3';

export const endpoints = [
  ep(
    'screen-address',
    'TransferGate Address Screening',
    'Screens an address against TransferGate.globalBlacklist and runs a synthetic USDC transfer approval probe.',
    '2000',
    { type: 'object', properties: { address: { type: 'string' }, token: { type: 'string' } }, required: ['address'] },
    { address: SAMPLE_ADDR, token: 'USDC' },
    async (p) => {
      const addr = getAddress(reqAddress(p, 'address'));
      const token = await resolveToken(p.token || 'USDC');
      const data = encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [addr, 1000n] });
      const [blacklisted, check] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [addr] }),
        runCheckApproval(token.address, 0n, data)
      ]);
      return wrapResult('gate-screen-address', { address: addr, token: token.symbol || token.address }, {
        address: addr,
        global_blacklist: Boolean(blacklisted),
        transfer_probe: check
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'check-transfer',
    'Check ERC-20 Transfer Approval',
    'Simulates TransferGate.checkApproval for an ERC-20 transfer(to, amountAtomic) and returns the exact ApprovalResult and reason enum.',
    '2000',
    { type: 'object', properties: { token: { type: 'string' }, to: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['to', 'amountAtomic'] },
    { token: 'USDC', to: SAMPLE_PAYTO, amountAtomic: '2000' },
    async (p) => {
      const token = await resolveToken(p.token || 'USDC');
      const to = getAddress(reqAddress(p, 'to'));
      const amt = parseUint(p.amountAtomic, 'amountAtomic');
      const data = encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [to, amt] });
      const check = await runCheckApproval(token.address, 0n, data);
      return wrapResult('gate-check-transfer', { token: token.address, to, amountAtomic: amt.toString() }, check, [
        { kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }
      ]);
    }
  ),

  ep(
    'check-batch',
    'Check Batch Call Approvals',
    'Runs TransferGate.checkApproval across up to 10 { target, valueWei, data } calls in parallel.',
    '3000',
    { type: 'object', properties: { calls: { type: 'array' } }, required: ['calls'] },
    { calls: [{ target: CANONICAL_TOKENS.USDC.address, valueWei: '0', data: '0xa9059cbb000000000000000000000000fcc1d28ad797d65cddb2a7219c5be6b062653cb300000000000000000000000000000000000000000000000000000000000007d0' }] },
    async (p) => {
      if (!Array.isArray(p.calls) || p.calls.length === 0 || p.calls.length > 10) {
        throw new ValidationError('params.calls must contain 1 to 10 items');
      }
      const results = await Promise.all(p.calls.map(async (c, idx) => {
        const target = getAddress(reqAddress(c, 'target'));
        const val = c.valueWei !== undefined ? parseUint(c.valueWei, 'valueWei', { allowZero: true }) : 0n;
        const data = c.data ? reqHex(c, 'data') : '0x';
        const res = await runCheckApproval(target, val, data);
        return { index: idx, target, ...res };
      }));
      return wrapResult('gate-check-batch', { count: results.length }, {
        all_approved: results.every((r) => r.approved),
        results
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'check-x402-payment',
    'Pre-Screen x402 Payment on TransferGate',
    'Checks globalBlacklist on payer/payTo and TransferGate.checkApproval for the USDC payment call before broadcasting an x402 settlement.',
    '2000',
    { type: 'object', properties: { payTo: { type: 'string' }, amountAtomic: { type: 'string' }, payer: { type: 'string' } }, required: ['payTo', 'amountAtomic'] },
    { payTo: SAMPLE_PAYTO, amountAtomic: '2000', payer: SAMPLE_ADDR },
    async (p) => {
      const payTo = getAddress(reqAddress(p, 'payTo'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const payer = p.payer ? getAddress(reqAddress(p, 'payer')) : null;
      const data = encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [payTo, amount] });
      const [payToBl, payerBl, approval] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [payTo] }),
        payer ? readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [payer] }) : false,
        runCheckApproval(CANONICAL_TOKENS.USDC.address, 0n, data)
      ]);
      const clear = !payToBl && !payerBl && approval.approved;
      return wrapResult('gate-check-x402-payment', { payTo, amountAtomic: amount.toString(), payer }, {
        clear_to_settle: clear,
        payto_blacklisted: Boolean(payToBl),
        payer_blacklisted: Boolean(payerBl),
        transfer_gate_result: approval
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'check-swap',
    'Pre-Screen DEX Swap on TransferGate',
    'Runs TransferGate.checkApproval for both approve(SwapRouter, amount) and SwapRouter.exactInputSingle.',
    '2500',
    { type: 'object', properties: { tokenIn: { type: 'string' }, tokenOut: { type: 'string' }, amountInAtomic: { type: 'string' }, recipient: { type: 'string' } }, required: ['amountInAtomic', 'recipient'] },
    { tokenIn: 'USDC', tokenOut: 'WCENT', amountInAtomic: '100000', recipient: SAMPLE_ADDR },
    async (p) => {
      const tokenIn = await resolveToken(p.tokenIn || 'USDC');
      const tokenOut = await resolveToken(p.tokenOut || 'WCENT');
      const amountIn = parseUint(p.amountInAtomic, 'amountInAtomic');
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const approveData = encodeFunctionData({ abi: ABIS.erc20, functionName: 'approve', args: [CONTRACTS.swapRouter.address, amountIn] });
      const swapData = encodeFunctionData({
        abi: ABIS.swapRouter,
        functionName: 'exactInputSingle',
        args: [{ tokenIn: tokenIn.address, tokenOut: tokenOut.address, fee: 3000, recipient, deadline: BigInt(Math.floor(Date.now() / 1000) + 600), amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }]
      });
      const [approveGate, swapGate] = await Promise.all([
        runCheckApproval(tokenIn.address, 0n, approveData),
        runCheckApproval(CONTRACTS.swapRouter.address, 0n, swapData)
      ]);
      return wrapResult('gate-check-swap', { tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountInAtomic: amountIn.toString() }, {
        approve_gate: approveGate,
        swap_gate: swapGate,
        all_approved: approveGate.approved && swapGate.approved
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'check-bridge',
    'Pre-Screen Hyperlane Bridge-Out on TransferGate',
    'Checks TransferGate.checkApproval for a Hyperlane transferRemote call leaving Incentiv.',
    '2500',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' }, recipient: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['recipient', 'amountAtomic'] },
    { symbol: 'USDC', remoteChain: 'base', recipient: SAMPLE_ADDR, amountAtomic: '1000000' },
    async (p) => {
      const symbol = reqString(p, 'symbol', { defaultVal: 'USDC' }).toUpperCase();
      const chain = reqString(p, 'remoteChain', { defaultVal: 'base' }).toLowerCase();
      const route = BRIDGE_ROUTES.find((r) => r.symbol === symbol && r.remoteChain === chain && r.incentivToken);
      if (!route) throw new ValidationError(`No bridged synthetic token route for ${symbol} -> ${chain}`);
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const recipient32 = '0x' + '0'.repeat(24) + recipient.slice(2).toLowerCase();
      const domainMap = { ethereum: 1, base: 8453, arbitrum: 42161, optimism: 10, bsc: 56, polygon: 137 };
      const data = encodeFunctionData({ abi: ABIS.hyperlaneRouter, functionName: 'transferRemote', args: [domainMap[chain], recipient32, amount] });
      const check = await runCheckApproval(route.incentivToken, 0n, data);
      return wrapResult('gate-check-bridge', { symbol, remoteChain: chain, amountAtomic: amount.toString() }, check, [
        { kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }
      ]);
    }
  ),

  ep(
    'blacklist-batch',
    'Batch Global Blacklist Screening',
    'Queries TransferGate.globalBlacklist(address) for up to 25 addresses in parallel.',
    '2500',
    { type: 'object', properties: { addresses: { type: 'array' } }, required: ['addresses'] },
    { addresses: [SAMPLE_ADDR, SAMPLE_PAYTO] },
    async (p) => {
      if (!Array.isArray(p.addresses) || p.addresses.length === 0 || p.addresses.length > 25) {
        throw new ValidationError('params.addresses must contain 1 to 25 addresses');
      }
      const addrs = p.addresses.map((a) => getAddress(reqAddress({ a }, 'a')));
      const flags = await Promise.all(addrs.map((address) =>
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [address] })
      ));
      const results = addrs.map((address, i) => ({ address, blacklisted: Boolean(flags[i]) }));
      return wrapResult('gate-blacklist-batch', { count: results.length }, {
        any_blacklisted: results.some((r) => r.blacklisted),
        results
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'escrow-risk',
    'TransferGate Escrow & Rejection Classification',
    'Evaluates sender + recipient against TransferGate and classifies execution risk (CLEAR, ESCROW_PENDING, BLOCKED_BLACKLIST, BLOCKED_WHITELIST).',
    '2500',
    { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, token: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['from', 'to'] },
    { from: SAMPLE_ADDR, to: SAMPLE_PAYTO, token: 'USDC', amountAtomic: '10000' },
    async (p) => {
      const from = getAddress(reqAddress(p, 'from'));
      const to = getAddress(reqAddress(p, 'to'));
      const token = await resolveToken(p.token || 'USDC');
      const amt = p.amountAtomic ? parseUint(p.amountAtomic, 'amountAtomic') : 1000n;
      const [fromBl, toBl, probe] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [from] }),
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [to] }),
        runCheckApproval(token.address, 0n, encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [to, amt] }))
      ]);
      let classification = 'CLEAR';
      if (fromBl || toBl || probe.reason.includes('BLACKLIST')) classification = 'BLOCKED_BLACKLIST';
      else if (probe.reason === 'PENDING') classification = 'ESCROW_PENDING';
      else if (probe.reason.includes('WHITELIST')) classification = 'BLOCKED_WHITELIST';
      return wrapResult('gate-escrow-risk', { from, to, token: token.address }, {
        classification,
        from_blacklisted: Boolean(fromBl),
        to_blacklisted: Boolean(toBl),
        probe
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'counterparty-pair',
    'Bidirectional Counterparty Gate Check',
    'Runs TransferGate.checkApproval and globalBlacklist checks in both directions (A->B and B->A) for a token and amount.',
    '2500',
    { type: 'object', properties: { addressA: { type: 'string' }, addressB: { type: 'string' }, token: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['addressA', 'addressB'] },
    { addressA: SAMPLE_ADDR, addressB: SAMPLE_PAYTO, token: 'USDC', amountAtomic: '5000' },
    async (p) => {
      const a = getAddress(reqAddress(p, 'addressA'));
      const b = getAddress(reqAddress(p, 'addressB'));
      const token = await resolveToken(p.token || 'USDC');
      const amt = p.amountAtomic ? parseUint(p.amountAtomic, 'amountAtomic') : 5000n;
      const [aBl, bBl, ab, ba] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [a] }),
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [b] }),
        runCheckApproval(token.address, 0n, encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [b, amt] })),
        runCheckApproval(token.address, 0n, encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [a, amt] }))
      ]);
      return wrapResult('gate-counterparty-pair', { addressA: a, addressB: b, token: token.address }, {
        bidirectional_clear: !aBl && !bBl && ab.approved && ba.approved,
        a_blacklisted: Boolean(aBl),
        b_blacklisted: Boolean(bBl),
        a_to_b: ab,
        b_to_a: ba
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.transferGate.address }]);
    }
  ),

  ep(
    'policy-report',
    'TransferGate Contract & Policy Audit',
    'Verifies TransferGate bytecode hash against Incentiv Mainnet manifest, lists all 7 ApprovalResult enums, and executes a live USDC probe.',
    '1500',
    { type: 'object', properties: {} },
    {},
    async () => {
      const gate = CONTRACTS.transferGate.address;
      const [code, probe] = await Promise.all([
        incentivClient.getCode({ address: gate }),
        runCheckApproval(CANONICAL_TOKENS.USDC.address, 0n, encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [SAMPLE_PAYTO, 1000n] }))
      ]);
      const hash = code && code !== '0x' ? keccak256(code) : null;
      return wrapResult('gate-policy-report', {}, {
        transfer_gate: gate,
        live_code_hash: hash,
        matches_pinned: hash === CONTRACTS.transferGate.codeHash,
        rejection_reasons: TRANSFER_GATE_REASONS,
        sample_usdc_probe: probe
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: gate }]);
    }
  )
];
