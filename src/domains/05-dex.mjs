import { concatHex, encodeFunctionData, getAddress, pad, numberToHex } from 'viem';
import { ABIS, CANONICAL_TOKENS, CONTRACTS, DEX_POOLS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { incentivClient, readContractSafe, resolveToken, wrapResult, ZERO_ADDR } from '../lib/clients.mjs';
import { formatAtomic, mulDiv, optInt, parseUint, reqAddress, sameAddr, ValidationError } from '../lib/math.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `dex-${slug}`,
  domain: 'dex-swaps',
  method: 'POST',
  path: `/incentiv/dex/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'dex', 'uniswap-v3', slug],
  inputSchema,
  exampleInput,
  handler
});

export const endpoints = [
  ep(
    'pools-overview',
    'Canonical Incentiv DEX Pools Overview',
    'Reads live slot0, liquidity, token0, token1, and fee across all 5 canonical Incentiv Uniswap V3 pools.',
    '2000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const pools = await Promise.all(DEX_POOLS.map(async (p) => {
        const [slot0, liq, t0, t1] = await Promise.all([
          readContractSafe(incentivClient, { address: p.address, abi: ABIS.dexPool, functionName: 'slot0' }),
          readContractSafe(incentivClient, { address: p.address, abi: ABIS.dexPool, functionName: 'liquidity' }),
          readContractSafe(incentivClient, { address: p.address, abi: ABIS.dexPool, functionName: 'token0' }),
          readContractSafe(incentivClient, { address: p.address, abi: ABIS.dexPool, functionName: 'token1' })
        ]);
        return {
          name: p.name,
          address: p.address,
          fee_ppm: p.fee,
          token0: t0,
          token1: t1,
          sqrt_price_x96: slot0[0].toString(),
          tick: Number(slot0[1]),
          unlocked: Boolean(slot0[6]),
          liquidity: liq.toString()
        };
      }));
      return wrapResult('dex-pools-overview', {}, { router: CONTRACTS.swapRouter.address, quoter: CONTRACTS.quoterV3.address, pools }, [
        { kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }
      ]);
    }
  ),

  ep(
    'pool-state',
    'Single DEX Pool Live State',
    'Looks up any Uniswap V3 pool on Incentiv via DEX Factory and reads live slot0 and liquidity.',
    '1500',
    { type: 'object', properties: { tokenA: { type: 'string' }, tokenB: { type: 'string' }, fee: { type: 'integer' } }, required: ['tokenA', 'tokenB'] },
    { tokenA: 'USDC', tokenB: 'WCENT', fee: 3000 },
    async (p) => {
      const a = await resolveToken(p.tokenA);
      const b = await resolveToken(p.tokenB);
      const fee = optInt(p, 'fee', 100, 100000, 3000);
      const pool = getAddress(await readContractSafe(incentivClient, {
        address: CONTRACTS.dexFactory.address,
        abi: ABIS.dexFactory,
        functionName: 'getPool',
        args: [a.address, b.address, fee]
      }));
      if (sameAddr(pool, ZERO_ADDR)) {
        return wrapResult('dex-pool-state', { tokenA: a.address, tokenB: b.address, fee }, { exists: false, pool: null }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
      }
      const [slot0, liq, t0, t1] = await Promise.all([
        readContractSafe(incentivClient, { address: pool, abi: ABIS.dexPool, functionName: 'slot0' }),
        readContractSafe(incentivClient, { address: pool, abi: ABIS.dexPool, functionName: 'liquidity' }),
        readContractSafe(incentivClient, { address: pool, abi: ABIS.dexPool, functionName: 'token0' }),
        readContractSafe(incentivClient, { address: pool, abi: ABIS.dexPool, functionName: 'token1' })
      ]);
      return wrapResult('dex-pool-state', { tokenA: a.address, tokenB: b.address, fee }, {
        exists: true,
        pool,
        token0: t0,
        token1: t1,
        fee,
        sqrt_price_x96: slot0[0].toString(),
        tick: Number(slot0[1]),
        liquidity: liq.toString(),
        unlocked: Boolean(slot0[6])
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: pool }]);
    }
  ),

  ep(
    'quote-exact-in',
    'DEX Quote Exact Input',
    'Calls QuoterV3.quoteExactInputSingle live on Incentiv Mainnet.',
    '1500',
    { type: 'object', properties: { tokenIn: { type: 'string' }, tokenOut: { type: 'string' }, amountInAtomic: { type: 'string' }, fee: { type: 'integer' } }, required: ['tokenIn', 'tokenOut', 'amountInAtomic'] },
    { tokenIn: 'USDC', tokenOut: 'WCENT', amountInAtomic: '100000', fee: 3000 },
    async (p) => {
      const tin = await resolveToken(p.tokenIn);
      const tout = await resolveToken(p.tokenOut);
      const amtIn = parseUint(p.amountInAtomic, 'amountInAtomic');
      const fee = optInt(p, 'fee', 100, 100000, 3000);
      const q = await readContractSafe(incentivClient, {
        address: CONTRACTS.quoterV3.address,
        abi: ABIS.quoter,
        functionName: 'quoteExactInputSingle',
        args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: amtIn, fee, sqrtPriceLimitX96: 0n }]
      }, 'QuoterV3.quoteExactInputSingle');
      return wrapResult('dex-quote-exact-in', { tokenIn: tin.symbol || tin.address, tokenOut: tout.symbol || tout.address, amountInAtomic: amtIn.toString(), fee }, {
        token_in: tin.address,
        token_out: tout.address,
        amount_in_atomic: amtIn.toString(),
        amount_in_formatted: formatAtomic(amtIn, tin.decimals, Math.min(tin.decimals, 8)),
        amount_out_atomic: q[0].toString(),
        amount_out_formatted: formatAtomic(q[0], tout.decimals, Math.min(tout.decimals, 8)),
        sqrt_price_x96_after: q[1].toString(),
        initialized_ticks_crossed: Number(q[2]),
        gas_estimate: q[3].toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.quoterV3.address }]);
    }
  ),

  ep(
    'quote-exact-out',
    'DEX Quote Exact Output',
    'Calls QuoterV3.quoteExactOutputSingle live on Incentiv Mainnet.',
    '1500',
    { type: 'object', properties: { tokenIn: { type: 'string' }, tokenOut: { type: 'string' }, amountOutAtomic: { type: 'string' }, fee: { type: 'integer' } }, required: ['tokenIn', 'tokenOut', 'amountOutAtomic'] },
    { tokenIn: 'USDC', tokenOut: 'WCENT', amountOutAtomic: '10000000000000000000', fee: 3000 },
    async (p) => {
      const tin = await resolveToken(p.tokenIn);
      const tout = await resolveToken(p.tokenOut);
      const amtOut = parseUint(p.amountOutAtomic, 'amountOutAtomic');
      const fee = optInt(p, 'fee', 100, 100000, 3000);
      const q = await readContractSafe(incentivClient, {
        address: CONTRACTS.quoterV3.address,
        abi: ABIS.quoter,
        functionName: 'quoteExactOutputSingle',
        args: [{ tokenIn: tin.address, tokenOut: tout.address, amount: amtOut, fee, sqrtPriceLimitX96: 0n }]
      }, 'QuoterV3.quoteExactOutputSingle');
      return wrapResult('dex-quote-exact-out', { tokenIn: tin.symbol || tin.address, tokenOut: tout.symbol || tout.address, amountOutAtomic: amtOut.toString(), fee }, {
        token_in: tin.address,
        token_out: tout.address,
        amount_in_atomic: q[0].toString(),
        amount_in_formatted: formatAtomic(q[0], tin.decimals, Math.min(tin.decimals, 8)),
        amount_out_atomic: amtOut.toString(),
        amount_out_formatted: formatAtomic(amtOut, tout.decimals, Math.min(tout.decimals, 8)),
        gas_estimate: q[3].toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.quoterV3.address }]);
    }
  ),

  ep(
    'quote-multihop',
    'DEX Multi-Hop Quote via WCENT',
    'Encodes a 2-hop Uniswap V3 path (tokenIn -> WCENT -> tokenOut at 0.3% fee) and quotes live via QuoterV3.quoteExactInput.',
    '2000',
    { type: 'object', properties: { tokenIn: { type: 'string' }, tokenOut: { type: 'string' }, amountInAtomic: { type: 'string' } }, required: ['tokenIn', 'tokenOut', 'amountInAtomic'] },
    { tokenIn: 'USDC', tokenOut: 'WETH', amountInAtomic: '1000000' },
    async (p) => {
      const tin = await resolveToken(p.tokenIn);
      const tout = await resolveToken(p.tokenOut);
      if (sameAddr(tin.address, tout.address)) throw new ValidationError('tokenIn and tokenOut must differ');
      const amtIn = parseUint(p.amountInAtomic, 'amountInAtomic');
      const feeHex = numberToHex(3000, { size: 3 });
      const path = (sameAddr(tin.address, CONTRACTS.wcent.address) || sameAddr(tout.address, CONTRACTS.wcent.address))
        ? concatHex([tin.address, feeHex, tout.address])
        : concatHex([tin.address, feeHex, CONTRACTS.wcent.address, feeHex, tout.address]);
      const q = await readContractSafe(incentivClient, {
        address: CONTRACTS.quoterV3.address,
        abi: ABIS.quoter,
        functionName: 'quoteExactInput',
        args: [path, amtIn]
      }, 'QuoterV3.quoteExactInput');
      return wrapResult('dex-quote-multihop', { tokenIn: tin.symbol || tin.address, tokenOut: tout.symbol || tout.address, amountInAtomic: amtIn.toString() }, {
        encoded_path: path,
        hops: sameAddr(tin.address, CONTRACTS.wcent.address) || sameAddr(tout.address, CONTRACTS.wcent.address) ? 1 : 2,
        amount_in_atomic: amtIn.toString(),
        amount_out_atomic: q[0].toString(),
        amount_out_formatted: formatAtomic(q[0], tout.decimals, Math.min(tout.decimals, 8)),
        gas_estimate: q[2].toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.quoterV3.address }]);
    }
  ),

  ep(
    'cent-spot-price',
    'Live CENT/USD Spot Price from DEX',
    'Quotes 1 USDC and 1 USDT into WCENT via QuoterV3 to compute implied live CENT/USD price in integer micro-USD.',
    '1500',
    { type: 'object', properties: {} },
    {},
    async () => {
      const [qUsdc, qUsdt] = await Promise.all([
        readContractSafe(incentivClient, {
          address: CONTRACTS.quoterV3.address,
          abi: ABIS.quoter,
          functionName: 'quoteExactInputSingle',
          args: [{ tokenIn: CANONICAL_TOKENS.USDC.address, tokenOut: CONTRACTS.wcent.address, amountIn: 1_000_000n, fee: 3000, sqrtPriceLimitX96: 0n }]
        }),
        readContractSafe(incentivClient, {
          address: CONTRACTS.quoterV3.address,
          abi: ABIS.quoter,
          functionName: 'quoteExactInputSingle',
          args: [{ tokenIn: CANONICAL_TOKENS.USDT.address, tokenOut: CONTRACTS.wcent.address, amountIn: 1_000_000n, fee: 3000, sqrtPriceLimitX96: 0n }]
        })
      ]);
      const wcentPerUsdc = qUsdc[0];
      const wcentPerUsdt = qUsdt[0];
      // 1 CENT = 10^18 wei; micro-USD per CENT = floor(10^24 / wcentPerUsd)
      const microUsdPerCentUsdc = wcentPerUsdc > 0n ? (1_000_000n * (10n ** 18n)) / wcentPerUsdc : 0n;
      const microUsdPerCentUsdt = wcentPerUsdt > 0n ? (1_000_000n * (10n ** 18n)) / wcentPerUsdt : 0n;
      return wrapResult('dex-cent-spot-price', {}, {
        wcent_per_1_usdc_wei: wcentPerUsdc.toString(),
        wcent_per_1_usdc: formatAtomic(wcentPerUsdc, 18, 6),
        usd_per_cent_via_usdc: formatAtomic(microUsdPerCentUsdc, 6, 6),
        wcent_per_1_usdt: formatAtomic(wcentPerUsdt, 18, 6),
        usd_per_cent_via_usdt: formatAtomic(microUsdPerCentUsdt, 6, 6)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.quoterV3.address }]);
    }
  ),

  ep(
    'build-swap-calldata',
    'Build Unsigned DEX Swap Calldata',
    'Quotes exactInputSingle on QuoterV3, applies integer slippageBps floor rounding, and builds unsigned approve + SwapRouter.exactInputSingle calldata.',
    '2000',
    { type: 'object', properties: { tokenIn: { type: 'string' }, tokenOut: { type: 'string' }, amountInAtomic: { type: 'string' }, recipient: { type: 'string' }, slippageBps: { type: 'integer' } }, required: ['tokenIn', 'tokenOut', 'amountInAtomic', 'recipient'] },
    { tokenIn: 'USDC', tokenOut: 'WCENT', amountInAtomic: '100000', recipient: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB', slippageBps: 300 },
    async (p) => {
      const tin = await resolveToken(p.tokenIn);
      const tout = await resolveToken(p.tokenOut);
      const amtIn = parseUint(p.amountInAtomic, 'amountInAtomic');
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const slippageBps = optInt(p, 'slippageBps', 1, 5000, 300);
      const q = await readContractSafe(incentivClient, {
        address: CONTRACTS.quoterV3.address,
        abi: ABIS.quoter,
        functionName: 'quoteExactInputSingle',
        args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: amtIn, fee: 3000, sqrtPriceLimitX96: 0n }]
      });
      const expectedOut = q[0];
      const minOut = mulDiv(expectedOut, BigInt(10000 - slippageBps), 10000n);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const approveCalldata = encodeFunctionData({ abi: ABIS.erc20, functionName: 'approve', args: [CONTRACTS.swapRouter.address, amtIn] });
      const swapCalldata = encodeFunctionData({
        abi: ABIS.swapRouter,
        functionName: 'exactInputSingle',
        args: [{ tokenIn: tin.address, tokenOut: tout.address, fee: 3000, recipient, deadline, amountIn: amtIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }]
      });
      return wrapResult('dex-build-swap-calldata', { tokenIn: tin.address, tokenOut: tout.address, amountInAtomic: amtIn.toString(), slippageBps }, {
        unsigned: true,
        expected_out_atomic: expectedOut.toString(),
        amount_out_minimum_atomic: minOut.toString(),
        deadline: deadline.toString(),
        steps: [
          { to: tin.address, value: '0', data: approveCalldata, action: 'erc20_approve' },
          { to: CONTRACTS.swapRouter.address, value: '0', data: swapCalldata, action: 'exact_input_single' }
        ]
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.quoterV3.address }]);
    }
  ),

  ep(
    'build-usdc-to-cent-userop',
    'Build Unsigned Smart-Account USDC->CENT Swap Batch',
    'Quotes USDC->WCENT + live paymaster fee and returns unsigned executeBatch calldata (paymaster transfer + approve + exactInputSingle + unwrapWETH9 to recipient).',
    '2500',
    { type: 'object', properties: { amountUsdcAtomic: { type: 'string' }, recipient: { type: 'string' }, slippageBps: { type: 'integer' } }, required: ['amountUsdcAtomic', 'recipient'] },
    { amountUsdcAtomic: '100000', recipient: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB', slippageBps: 300 },
    async (p) => {
      const amountIn = parseUint(p.amountUsdcAtomic, 'amountUsdcAtomic');
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const slippageBps = optInt(p, 'slippageBps', 1, 5000, 300);
      const [q, pmFee] = await Promise.all([
        readContractSafe(incentivClient, {
          address: CONTRACTS.quoterV3.address,
          abi: ABIS.quoter,
          functionName: 'quoteExactInputSingle',
          args: [{ tokenIn: CANONICAL_TOKENS.USDC.address, tokenOut: CONTRACTS.wcent.address, amountIn, fee: 3000, sqrtPriceLimitX96: 0n }]
        }),
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'requiredPaymentUsdc', args: [380000n] })
      ]);
      const minOut = mulDiv(q[0], BigInt(10000 - slippageBps), 10000n);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const multicallData = encodeFunctionData({
        abi: ABIS.swapRouter,
        functionName: 'multicall',
        args: [[
          encodeFunctionData({ abi: ABIS.swapRouter, functionName: 'exactInputSingle', args: [{ tokenIn: CANONICAL_TOKENS.USDC.address, tokenOut: CONTRACTS.wcent.address, fee: 3000, recipient: CONTRACTS.swapRouter.address, deadline, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] }),
          encodeFunctionData({ abi: ABIS.swapRouter, functionName: 'unwrapWETH9', args: [minOut, recipient] })
        ]]
      });
      const executeBatch = encodeFunctionData({
        abi: ABIS.account,
        functionName: 'executeBatch',
        args: [
          [CANONICAL_TOKENS.USDC.address, CANONICAL_TOKENS.USDC.address, CONTRACTS.swapRouter.address],
          [0n, 0n, 0n],
          [
            encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [CONTRACTS.unifiedTokenPaymaster.address, pmFee] }),
            encodeFunctionData({ abi: ABIS.erc20, functionName: 'approve', args: [CONTRACTS.swapRouter.address, amountIn] }),
            multicallData
          ]
        ]
      });
      return wrapResult('dex-build-usdc-to-cent-userop', { amountUsdcAtomic: amountIn.toString(), recipient, slippageBps }, {
        unsigned: true,
        paymaster: CONTRACTS.unifiedTokenPaymaster.address,
        estimated_paymaster_fee_usdc: formatAtomic(pmFee, 6, 6),
        expected_cent_out: formatAtomic(q[0], 18, 6),
        min_cent_out: formatAtomic(minOut, 18, 6),
        execute_batch_calldata: executeBatch
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'lp-position',
    'Read Uniswap V3 LP NFT Position',
    'Reads ownerOf(tokenId) and positions(tokenId) from Incentiv DEX NonfungiblePositionManager.',
    '1500',
    { type: 'object', properties: { tokenId: { type: 'string' } }, required: ['tokenId'] },
    { tokenId: '1' },
    async (p) => {
      const tokenId = parseUint(p.tokenId, 'tokenId');
      const pm = CONTRACTS.positionManager.address;
      const [owner, pos] = await Promise.all([
        readContractSafe(incentivClient, { address: pm, abi: ABIS.positionManager, functionName: 'ownerOf', args: [tokenId] }, 'PositionManager.ownerOf'),
        readContractSafe(incentivClient, { address: pm, abi: ABIS.positionManager, functionName: 'positions', args: [tokenId] }, 'PositionManager.positions')
      ]);
      return wrapResult('dex-lp-position', { tokenId: tokenId.toString() }, {
        token_id: tokenId.toString(),
        owner,
        token0: pos[2],
        token1: pos[3],
        fee: Number(pos[4]),
        tick_lower: Number(pos[5]),
        tick_upper: Number(pos[6]),
        liquidity: pos[7].toString(),
        tokens_owed_0: pos[10].toString(),
        tokens_owed_1: pos[11].toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: pm }]);
    }
  ),

  ep(
    'slippage-audit',
    'DEX Trade Price Impact & Slippage Audit',
    'Compares a small baseline quote against the full trade size on QuoterV3 to compute exact integer price impact in basis points.',
    '2000',
    { type: 'object', properties: { tokenIn: { type: 'string' }, tokenOut: { type: 'string' }, amountInAtomic: { type: 'string' } }, required: ['tokenIn', 'tokenOut', 'amountInAtomic'] },
    { tokenIn: 'USDC', tokenOut: 'WCENT', amountInAtomic: '100000000' },
    async (p) => {
      const tin = await resolveToken(p.tokenIn);
      const tout = await resolveToken(p.tokenOut);
      const amtIn = parseUint(p.amountInAtomic, 'amountInAtomic');
      const refIn = amtIn >= 1000n ? amtIn / 100n : 1n;
      const [qRef, qFull] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.quoterV3.address, abi: ABIS.quoter, functionName: 'quoteExactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: refIn, fee: 3000, sqrtPriceLimitX96: 0n }] }),
        readContractSafe(incentivClient, { address: CONTRACTS.quoterV3.address, abi: ABIS.quoter, functionName: 'quoteExactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: amtIn, fee: 3000, sqrtPriceLimitX96: 0n }] })
      ]);
      const linearExpected = mulDiv(qRef[0], amtIn, refIn);
      const actual = qFull[0];
      const impactBps = linearExpected > 0n && linearExpected > actual ? mulDiv(linearExpected - actual, 10000n, linearExpected) : 0n;
      return wrapResult('dex-slippage-audit', { tokenIn: tin.address, tokenOut: tout.address, amountInAtomic: amtIn.toString() }, {
        linear_expected_out_atomic: linearExpected.toString(),
        actual_quoted_out_atomic: actual.toString(),
        price_impact_bps: impactBps.toString(),
        recommended_min_slippage_bps: (impactBps + 50n).toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.quoterV3.address }]);
    }
  )
];
