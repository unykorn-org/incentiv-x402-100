import { encodeFunctionData, getAddress, keccak256, toHex } from 'viem';
import { ABIS, CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { bundlerRpc, incentivClient, readContractSafe, resolveToken, wrapResult } from '../lib/clients.mjs';
import { formatAtomic, mulDiv, optInt, parseDecimalToAtomic, parseUint, reqAddress } from '../lib/math.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `pm-${slug}`,
  domain: 'paymaster-gas',
  method: 'POST',
  path: `/incentiv/paymaster/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'paymaster', 'gas', slug],
  inputSchema,
  exampleInput,
  handler
});

export const endpoints = [
  ep(
    'config',
    'Unified Token Paymaster Configuration',
    'Reads live on-chain configuration of Incentiv UnifiedTokenPaymaster: quoter, WCENT, USDC token, pool fee, minPaymentUsdc, overheadGas, maxVerificationGas, and EntryPoint deposit.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const pm = CONTRACTS.unifiedTokenPaymaster.address;
      const [quoter, wcent, usdcToken, usdcPoolFee, minPaymentUsdc, overheadGas, maxVerificationGas, deposit] = await Promise.all([
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'quoter' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'wcent' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'usdcToken' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'usdcPoolFee' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'minPaymentUsdc' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'overheadGas' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'maxVerificationGas' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'getDeposit' })
      ]);
      return wrapResult('pm-config', {}, {
        paymaster: pm,
        quoter,
        wcent,
        usdc_token: usdcToken,
        usdc_pool_fee_ppm: Number(usdcPoolFee),
        min_payment_usdc_atomic: minPaymentUsdc.toString(),
        min_payment_usdc: formatAtomic(minPaymentUsdc, 6, 6),
        overhead_gas: overheadGas.toString(),
        max_verification_gas: maxVerificationGas.toString(),
        entrypoint_deposit_wei: deposit.toString(),
        entrypoint_deposit_cent: formatAtomic(deposit, 18, 6)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: pm }]);
    }
  ),

  ep(
    'deposit',
    'Paymaster Liquidity & Ops Capacity',
    'Reads UnifiedTokenPaymaster EntryPoint deposit and live gasPrice to compute how many average UserOperations the paymaster deposit can sponsor.',
    '1000',
    { type: 'object', properties: { gasPerUserOp: { type: 'string' } } },
    { gasPerUserOp: '250000' },
    async (p) => {
      const gasPerOp = p.gasPerUserOp !== undefined ? parseUint(p.gasPerUserOp, 'gasPerUserOp') : 250000n;
      const [deposit, epBal, gasPrice] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'getDeposit' }),
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'balanceOf', args: [CONTRACTS.unifiedTokenPaymaster.address] }),
        incentivClient.getGasPrice()
      ]);
      const costPerOpWei = gasPerOp * gasPrice;
      const estimatedOps = costPerOpWei > 0n ? (deposit / costPerOpWei).toString() : '0';
      return wrapResult('pm-deposit', { gasPerUserOp: gasPerOp.toString() }, {
        paymaster: CONTRACTS.unifiedTokenPaymaster.address,
        get_deposit_wei: deposit.toString(),
        entrypoint_balance_wei: epBal.toString(),
        deposit_cent: formatAtomic(deposit, 18, 6),
        live_gas_price_wei: gasPrice.toString(),
        cost_per_op_wei: costPerOpWei.toString(),
        cost_per_op_cent: formatAtomic(costPerOpWei, 18, 6),
        estimated_sponsorable_ops: estimatedOps
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.unifiedTokenPaymaster.address }]);
    }
  ),

  ep(
    'token-check',
    'Paymaster Allowed Payment Tokens',
    'Checks allowedPaymentToken(address) on Incentiv UnifiedTokenPaymaster for one token or all canonical bridged tokens.',
    '1000',
    { type: 'object', properties: { token: { type: 'string' } } },
    { token: 'USDC' },
    async (p) => {
      const list = p.token ? [await resolveToken(p.token)] : Object.values(CANONICAL_TOKENS);
      const results = await Promise.all(list.map(async (t) => {
        const allowed = await readContractSafe(incentivClient, {
          address: CONTRACTS.unifiedTokenPaymaster.address,
          abi: ABIS.paymaster,
          functionName: 'allowedPaymentToken',
          args: [t.address]
        });
        return { symbol: t.symbol, address: t.address, allowed: Boolean(allowed) };
      }));
      return wrapResult('pm-token-check', { token: p.token || 'all_canonical' }, {
        paymaster: CONTRACTS.unifiedTokenPaymaster.address,
        results
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.unifiedTokenPaymaster.address }]);
    }
  ),

  ep(
    'quote-usdc-gas',
    'Quote USDC Gas Fee via Paymaster',
    'Calls paymaster.requiredPaymentUsdc(billableGas) live on-chain and compares against minPaymentUsdc.',
    '1500',
    { type: 'object', properties: { billableGas: { type: 'string' } }, required: ['billableGas'] },
    { billableGas: '260000' },
    async (p) => {
      const gas = parseUint(p.billableGas, 'billableGas');
      const pm = CONTRACTS.unifiedTokenPaymaster.address;
      const [requiredUsdc, minUsdc, overheadGas] = await Promise.all([
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'requiredPaymentUsdc', args: [gas] }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'minPaymentUsdc' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'overheadGas' })
      ]);
      return wrapResult('pm-quote-usdc-gas', { billableGas: gas.toString() }, {
        billable_gas: gas.toString(),
        overhead_gas: overheadGas.toString(),
        required_usdc_atomic: requiredUsdc.toString(),
        required_usdc: formatAtomic(requiredUsdc, 6, 6),
        min_payment_usdc_atomic: minUsdc.toString(),
        min_payment_usdc: formatAtomic(minUsdc, 6, 6),
        effective_usdc_atomic: (requiredUsdc > minUsdc ? requiredUsdc : minUsdc).toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: pm }]);
    }
  ),

  ep(
    'gas-payment-options',
    'Live Gas Payment Options (CENT vs USDC)',
    'Returns live Incentiv gas price, priority fee, EOA USDC transfer CENT estimate, and UnifiedTokenPaymaster USDC fee options.',
    '1500',
    { type: 'object', properties: {} },
    {},
    async () => {
      const pm = CONTRACTS.unifiedTokenPaymaster.address;
      const [gasPrice, blk, minUsdc, req250k] = await Promise.all([
        incentivClient.getGasPrice(),
        incentivClient.getBlock({ blockTag: 'latest' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'minPaymentUsdc' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'requiredPaymentUsdc', args: [250000n] })
      ]);
      const eoaTransferWei = 65000n * gasPrice;
      const eoaCapWei = 120000n * gasPrice;
      return wrapResult('pm-gas-payment-options', {}, {
        block_number: blk.number.toString(),
        base_fee_wei: (blk.baseFeePerGas || 0n).toString(),
        gas_price_wei: gasPrice.toString(),
        eoa_native: {
          gas_token: 'CENT',
          typical_gas_units: '65000',
          typical_cost_wei: eoaTransferWei.toString(),
          typical_cost_cent: formatAtomic(eoaTransferWei, 18, 6),
          cap_120k_cost_cent: formatAtomic(eoaCapWei, 18, 6)
        },
        userop_paymaster: {
          gas_token: 'USDC',
          paymaster: pm,
          min_payment_usdc: formatAtomic(minUsdc, 6, 6),
          quote_250k_gas_usdc: formatAtomic(req250k, 6, 6)
        }
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: pm }]);
    }
  ),

  ep(
    'compare-eoa-vs-userop',
    'Compare EOA vs Smart-Account x402 Cost',
    'Integer-only comparison of paying an x402 call via incentiv-eoa-tx (USDC + CENT gas) vs incentiv-userop (USDC + paymaster USDC gas), converted via live DEX quote.',
    '2000',
    { type: 'object', properties: { amountUsdc: { type: 'string' }, billableGas: { type: 'string' } }, required: ['amountUsdc'] },
    { amountUsdc: '0.002', billableGas: '260000' },
    async (p) => {
      const amountAtomic = parseDecimalToAtomic(p.amountUsdc, 6, 'amountUsdc');
      const billableGas = p.billableGas !== undefined ? parseUint(p.billableGas, 'billableGas') : 260000n;
      const [gasPrice, reqPmUsdc, minPmUsdc, quoteRes] = await Promise.all([
        incentivClient.getGasPrice(),
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'requiredPaymentUsdc', args: [billableGas] }),
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'minPaymentUsdc' }),
        readContractSafe(incentivClient, {
          address: CONTRACTS.quoterV3.address,
          abi: ABIS.quoter,
          functionName: 'quoteExactInputSingle',
          args: [{ tokenIn: CANONICAL_TOKENS.USDC.address, tokenOut: CONTRACTS.wcent.address, amountIn: 1_000_000n, fee: 3000, sqrtPriceLimitX96: 0n }]
        })
      ]);
      const wcentPerUsdc = quoteRes[0];
      const eoaGasWei = 65000n * gasPrice;
      const eoaGasUsdcEquiv = wcentPerUsdc > 0n ? mulDiv(eoaGasWei, 1_000_000n, wcentPerUsdc) : 0n;
      const pmGasUsdc = reqPmUsdc > minPmUsdc ? reqPmUsdc : minPmUsdc;
      return wrapResult('pm-compare-eoa-vs-userop', { amountUsdc: p.amountUsdc, billableGas: billableGas.toString() }, {
        payment_usdc: formatAtomic(amountAtomic, 6, 6),
        eoa_scheme: {
          scheme: 'incentiv-eoa-tx',
          requires_cent: true,
          gas_wei: eoaGasWei.toString(),
          gas_cent: formatAtomic(eoaGasWei, 18, 6),
          gas_usdc_equivalent: formatAtomic(eoaGasUsdcEquiv, 6, 6),
          total_usdc_equivalent: formatAtomic(amountAtomic + eoaGasUsdcEquiv, 6, 6)
        },
        userop_scheme: {
          scheme: 'incentiv-userop',
          requires_cent: false,
          paymaster_gas_usdc: formatAtomic(pmGasUsdc, 6, 6),
          total_usdc: formatAtomic(amountAtomic + pmGasUsdc, 6, 6)
        },
        delta_usdc_atomic: (pmGasUsdc - eoaGasUsdcEquiv).toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'basefee-telemetry',
    'MinBaseFeeGovernor & Block Gas Telemetry',
    'Reads the latest 5 Incentiv Mainnet blocks to report dynamic baseFeePerGas, eth_gasPrice, gas utilization bps, and block timestamps.',
    '1500',
    { type: 'object', properties: { blocks: { type: 'integer' } } },
    { blocks: 5 },
    async (p) => {
      const count = optInt(p, 'blocks', 1, 10, 5);
      const latestNum = await incentivClient.getBlockNumber();
      const nums = Array.from({ length: count }, (_, i) => latestNum - BigInt(i)).filter((n) => n >= 0n);
      const [gasPrice, blocks] = await Promise.all([
        incentivClient.getGasPrice(),
        Promise.all(nums.map((n) => incentivClient.getBlock({ blockNumber: n })))
      ]);
      const items = blocks.map((b) => ({
        number: b.number.toString(),
        timestamp: b.timestamp.toString(),
        base_fee_wei: (b.baseFeePerGas || 0n).toString(),
        gas_used: b.gasUsed.toString(),
        gas_limit: b.gasLimit.toString(),
        utilization_bps: b.gasLimit > 0n ? mulDiv(b.gasUsed, 10000n, b.gasLimit).toString() : '0',
        tx_count: b.transactions.length
      }));
      const sumFee = blocks.reduce((a, b) => a + (b.baseFeePerGas || 0n), 0n);
      const avgFee = blocks.length ? sumFee / BigInt(blocks.length) : 0n;
      return wrapResult('pm-basefee-telemetry', { blocks: count }, {
        live_gas_price_wei: gasPrice.toString(),
        avg_base_fee_wei: avgFee.toString(),
        blocks: items
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'cent-budget-planner',
    'EOA CENT & USDC Gas Budget Planner',
    'Computes exact expected and 2x-headroom native CENT required for N transactions and quotes the equivalent USDC swap input via QuoterV3.',
    '1500',
    { type: 'object', properties: { txCount: { type: 'integer' }, gasPerTx: { type: 'string' } }, required: ['txCount'] },
    { txCount: 100, gasPerTx: '65000' },
    async (p) => {
      const txCount = optInt(p, 'txCount', 1, 100000, 100);
      const gasPerTx = p.gasPerTx !== undefined ? parseUint(p.gasPerTx, 'gasPerTx') : 65000n;
      const gasPrice = await incentivClient.getGasPrice();
      const expectedWei = BigInt(txCount) * gasPerTx * gasPrice;
      const headroomWei = expectedWei * 2n;
      const usdcNeeded = await readContractSafe(incentivClient, {
        address: CONTRACTS.quoterV3.address,
        abi: ABIS.quoter,
        functionName: 'quoteExactOutputSingle',
        args: [{ tokenIn: CANONICAL_TOKENS.USDC.address, tokenOut: CONTRACTS.wcent.address, amount: headroomWei, fee: 3000, sqrtPriceLimitX96: 0n }]
      }).then((r) => r[0]).catch(() => null);
      return wrapResult('pm-cent-budget-planner', { txCount, gasPerTx: gasPerTx.toString() }, {
        tx_count: txCount,
        gas_per_tx: gasPerTx.toString(),
        live_gas_price_wei: gasPrice.toString(),
        expected_cent_wei: expectedWei.toString(),
        expected_cent: formatAtomic(expectedWei, 18, 6),
        recommended_2x_cent_wei: headroomWei.toString(),
        recommended_2x_cent: formatAtomic(headroomWei, 18, 6),
        estimated_usdc_for_2x_swap: usdcNeeded !== null ? formatAtomic(usdcNeeded, 6, 6) : null
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'health',
    'Paymaster & Bundler Readiness Check',
    'Verifies UnifiedTokenPaymaster bytecode hash, EntryPoint deposit > 0, USDC allowed, and Bundler eth_supportedEntryPoints.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const pm = CONTRACTS.unifiedTokenPaymaster.address;
      const [code, deposit, usdcAllowed, entryPoints] = await Promise.all([
        incentivClient.getCode({ address: pm }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'getDeposit' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'allowedPaymentToken', args: [CANONICAL_TOKENS.USDC.address] }),
        bundlerRpc('eth_supportedEntryPoints', [])
      ]);
      const codeHash = code && code !== '0x' ? keccak256(code) : null;
      const healthy = codeHash === CONTRACTS.unifiedTokenPaymaster.codeHash && deposit > 0n && Boolean(usdcAllowed) && Array.isArray(entryPoints) && entryPoints.length > 0;
      return wrapResult('pm-health', {}, {
        healthy,
        paymaster: pm,
        code_hash_ok: codeHash === CONTRACTS.unifiedTokenPaymaster.codeHash,
        deposit_cent: formatAtomic(deposit, 18, 6),
        usdc_allowed: Boolean(usdcAllowed),
        bundler_entrypoints: entryPoints
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }, { kind: 'bundler', url: INCENTIV_CHAIN.bundlerUrl }]);
    }
  ),

  ep(
    'simulate-paymaster-op',
    'Simulate Paymaster-Sponsored USDC UserOp',
    'Constructs a paymaster-sponsored USDC executeBatch UserOperation for a smart account and simulates gas via live Bundler eth_estimateUserOperationGas.',
    '3000',
    { type: 'object', properties: { sender: { type: 'string' }, payTo: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['sender', 'payTo', 'amountAtomic'] },
    { sender: '0xa25adE464ad001faddfBF38EA3ba668177Beda9b', payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9', amountAtomic: '2000' },
    async (p) => {
      const sender = getAddress(reqAddress(p, 'sender'));
      const payTo = getAddress(reqAddress(p, 'payTo'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const pm = CONTRACTS.unifiedTokenPaymaster.address;
      const [nonce, blk, feeQuote] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'getNonce', args: [sender, 0n] }),
        incentivClient.getBlock({ blockTag: 'latest' }),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.paymaster, functionName: 'requiredPaymentUsdc', args: [300000n] })
      ]);
      const callData = encodeFunctionData({
        abi: ABIS.account,
        functionName: 'executeBatch',
        args: [
          [CANONICAL_TOKENS.USDC.address, CANONICAL_TOKENS.USDC.address],
          [0n, 0n],
          [
            encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [pm, feeQuote] }),
            encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [payTo, amount] })
          ]
        ]
      });
      const tip = 1_000_000_000n;
      const baseFee = blk.baseFeePerGas || 30_000_000_000_000n;
      const est = await bundlerRpc('eth_estimateUserOperationGas', [{
        sender,
        nonce: toHex(nonce),
        callData,
        callGasLimit: '0x0',
        verificationGasLimit: '0x0',
        preVerificationGas: '0x0',
        maxFeePerGas: toHex(baseFee * 2n + tip),
        maxPriorityFeePerGas: toHex(tip),
        signature: '0x' + '00'.repeat(65)
      }, CONTRACTS.entryPoint.address]);
      return wrapResult('pm-simulate-paymaster-op', { sender, payTo, amountAtomic: amount.toString() }, {
        sender,
        paymaster: pm,
        quoted_paymaster_usdc_atomic: feeQuote.toString(),
        quoted_paymaster_usdc: formatAtomic(feeQuote, 6, 6),
        bundler_gas_estimate: est
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }, { kind: 'bundler', url: INCENTIV_CHAIN.bundlerUrl }]);
    }
  )
];
