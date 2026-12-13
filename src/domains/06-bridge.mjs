import { encodeFunctionData, getAddress, keccak256, pad } from 'viem';
import { ABIS, BRIDGE_ROUTES, CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN, REMOTE_CHAINS } from '../registry/mainnet.mjs';
import { incentivClient, readContractSafe, remoteClient, wrapResult } from '../lib/clients.mjs';
import { formatAtomic, parseUint, reqAddress, reqString, sameAddr, ValidationError } from '../lib/math.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `bridge-${slug}`,
  domain: 'hyperlane-bridge',
  method: 'POST',
  path: `/incentiv/bridge/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'bridge', 'hyperlane', slug],
  inputSchema,
  exampleInput,
  handler
});

function findRoute(symbol, chain) {
  const sym = String(symbol || 'USDC').toUpperCase();
  const ch = String(chain || 'base').toLowerCase();
  const route = BRIDGE_ROUTES.find((r) => r.symbol === sym && r.remoteChain === ch);
  if (!route) throw new ValidationError(`No Hyperlane route found for ${sym} <-> ${ch}`);
  return route;
}

const SAMPLE_ADDR = '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB';

export const endpoints = [
  ep(
    'routes',
    'Incentiv Hyperlane Bridge Route Directory',
    'Lists all canonical Hyperlane bridge routes into and out of Incentiv Mainnet (24101) with remote routers, wrapped tokens, and mailbox metadata.',
    '1000',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' } } },
    {},
    async (p) => {
      let routes = BRIDGE_ROUTES;
      if (p.symbol) routes = routes.filter((r) => r.symbol === String(p.symbol).toUpperCase());
      if (p.remoteChain) routes = routes.filter((r) => r.remoteChain === String(p.remoteChain).toLowerCase());
      return wrapResult('bridge-routes', { symbol: p.symbol || null, remoteChain: p.remoteChain || null }, {
        bridge_ui: INCENTIV_CHAIN.bridgeUrl,
        incentiv_domain: INCENTIV_CHAIN.id,
        mailbox: CONTRACTS.hyperlaneMailbox.address,
        remote_chains: Object.values(REMOTE_CHAINS).map(({ key, name, chainId, domain, nativeSymbol }) => ({ key, name, chainId, domain, nativeSymbol })),
        routes
      }, [{ kind: 'manifest', ref: 'IncentivNetwork/incentiv-mcp' }]);
    }
  ),

  ep(
    'route-detail',
    'Verify Live Hyperlane Bridge Route Pairing',
    'Verifies bidirectional Hyperlane router registration between the remote chain collateral router and Incentiv synthetic token.',
    '2000',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' } }, required: ['symbol', 'remoteChain'] },
    { symbol: 'USDC', remoteChain: 'base' },
    async (p) => {
      const route = findRoute(p.symbol, p.remoteChain);
      const { cfg, client } = remoteClient(route.remoteChain);
      const [wrapped, routerToIncentiv, routerToRemote] = await Promise.all([
        readContractSafe(client, { address: route.remoteRouter, abi: ABIS.hyperlaneRouter, functionName: 'wrappedToken' }, 'remote.wrappedToken').catch(() => null),
        readContractSafe(client, { address: route.remoteRouter, abi: ABIS.hyperlaneRouter, functionName: 'routers', args: [INCENTIV_CHAIN.id] }, 'remote.routers'),
        route.incentivToken
          ? readContractSafe(incentivClient, { address: route.incentivToken, abi: ABIS.hyperlaneRouter, functionName: 'routers', args: [cfg.domain] }, 'incentiv.routers')
          : null
      ]);
      const remotePointsTo = getAddress('0x' + routerToIncentiv.slice(-40));
      const incentivPointsTo = routerToRemote ? getAddress('0x' + routerToRemote.slice(-40)) : null;
      return wrapResult('bridge-route-detail', { symbol: route.symbol, remoteChain: route.remoteChain }, {
        ...route,
        remote_wrapped_token: wrapped,
        remote_router_targets_incentiv: remotePointsTo,
        incentiv_router_targets_remote: incentivPointsTo,
        bidirectional_verified: Boolean(
          (!route.incentivToken || sameAddr(remotePointsTo, route.incentivToken)) &&
          (!incentivPointsTo || sameAddr(incentivPointsTo, route.remoteRouter))
        )
      }, [{ kind: 'rpc', url: cfg.rpcUrl }, { kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'quote-in',
    'Quote Hyperlane Bridge-In Gas Fee',
    'Calls quoteTransferRemote(24101, recipient, amountAtomic) live on the remote chain router (e.g., Base -> Incentiv).',
    '2000',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' }, recipient: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['recipient', 'amountAtomic'] },
    { symbol: 'USDC', remoteChain: 'base', recipient: SAMPLE_ADDR, amountAtomic: '1000000' },
    async (p) => {
      const route = findRoute(p.symbol || 'USDC', p.remoteChain || 'base');
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const recipient32 = pad(recipient.toLowerCase(), { size: 32 });
      const { cfg, client } = remoteClient(route.remoteChain);
      const quotes = await readContractSafe(client, {
        address: route.remoteRouter,
        abi: ABIS.hyperlaneRouter,
        functionName: 'quoteTransferRemote',
        args: [INCENTIV_CHAIN.id, recipient32, amount]
      }, 'remote.quoteTransferRemote');
      const nativeFee = quotes.filter((q) => sameAddr(q.token, '0x0000000000000000000000000000000000000000')).reduce((a, q) => a + q.amount, 0n);
      return wrapResult('bridge-quote-in', { symbol: route.symbol, remoteChain: route.remoteChain, amountAtomic: amount.toString() }, {
        remote_chain: cfg.name,
        native_symbol: cfg.nativeSymbol,
        native_fee_wei: nativeFee.toString(),
        native_fee_formatted: formatAtomic(nativeFee, 18, 6),
        raw_quotes: quotes
      }, [{ kind: 'rpc', url: cfg.rpcUrl, contract: route.remoteRouter }]);
    }
  ),

  ep(
    'quote-out',
    'Quote Hyperlane Bridge-Out Gas Fee (Incentiv -> EVM)',
    'Calls quoteTransferRemote(remoteDomain, recipient, amountAtomic) live on the Incentiv synthetic bridged token.',
    '2000',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' }, recipient: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['recipient', 'amountAtomic'] },
    { symbol: 'USDC', remoteChain: 'base', recipient: SAMPLE_ADDR, amountAtomic: '1000000' },
    async (p) => {
      const route = findRoute(p.symbol || 'USDC', p.remoteChain || 'base');
      if (!route.incentivToken) throw new ValidationError(`Bridge-out synthetic token not configured for ${route.symbol} -> ${route.remoteChain}`);
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const recipient32 = pad(recipient.toLowerCase(), { size: 32 });
      const cfg = REMOTE_CHAINS[route.remoteChain];
      const quotes = await readContractSafe(incentivClient, {
        address: route.incentivToken,
        abi: ABIS.hyperlaneRouter,
        functionName: 'quoteTransferRemote',
        args: [cfg.domain, recipient32, amount]
      }, 'incentiv.quoteTransferRemote');
      const nativeFee = quotes.filter((q) => sameAddr(q.token, '0x0000000000000000000000000000000000000000')).reduce((a, q) => a + q.amount, 0n);
      return wrapResult('bridge-quote-out', { symbol: route.symbol, remoteChain: route.remoteChain, amountAtomic: amount.toString() }, {
        destination_chain: cfg.name,
        incentiv_token: route.incentivToken,
        cent_fee_wei: nativeFee.toString(),
        cent_fee_formatted: formatAtomic(nativeFee, 18, 6),
        raw_quotes: quotes
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: route.incentivToken }]);
    }
  ),

  ep(
    'check-allowance',
    'Check Remote Bridge Token Balance & Allowance',
    'Reads remote chain ERC-20 balance, allowance to the Hyperlane router, and native gas balance before bridging into Incentiv.',
    '1500',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' }, owner: { type: 'string' } }, required: ['owner'] },
    { symbol: 'USDC', remoteChain: 'base', owner: SAMPLE_ADDR },
    async (p) => {
      const route = findRoute(p.symbol || 'USDC', p.remoteChain || 'base');
      const owner = getAddress(reqAddress(p, 'owner'));
      const { cfg, client } = remoteClient(route.remoteChain);
      const [bal, allowance, nativeBal] = await Promise.all([
        readContractSafe(client, { address: route.remoteToken, abi: ABIS.erc20, functionName: 'balanceOf', args: [owner] }),
        readContractSafe(client, { address: route.remoteToken, abi: ABIS.erc20, functionName: 'allowance', args: [owner, route.remoteRouter] }),
        client.getBalance({ address: owner })
      ]);
      return wrapResult('bridge-check-allowance', { symbol: route.symbol, remoteChain: route.remoteChain, owner }, {
        remote_chain: cfg.name,
        owner,
        remote_token: route.remoteToken,
        remote_router: route.remoteRouter,
        token_balance_atomic: bal.toString(),
        token_balance: formatAtomic(bal, route.decimals, route.decimals),
        allowance_atomic: allowance.toString(),
        native_gas_balance_wei: nativeBal.toString(),
        native_gas_formatted: formatAtomic(nativeBal, 18, 6)
      }, [{ kind: 'rpc', url: cfg.rpcUrl }]);
    }
  ),

  ep(
    'build-in-tx',
    'Build Unsigned Hyperlane Bridge-In Transactions',
    'Quotes live Hyperlane gas on the remote chain and returns unsigned approve + transferRemote transaction payloads to bridge into Incentiv.',
    '2500',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' }, recipient: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['recipient', 'amountAtomic'] },
    { symbol: 'USDC', remoteChain: 'base', recipient: SAMPLE_ADDR, amountAtomic: '1000000' },
    async (p) => {
      const route = findRoute(p.symbol || 'USDC', p.remoteChain || 'base');
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const recipient32 = pad(recipient.toLowerCase(), { size: 32 });
      const { cfg, client } = remoteClient(route.remoteChain);
      const quotes = await readContractSafe(client, {
        address: route.remoteRouter,
        abi: ABIS.hyperlaneRouter,
        functionName: 'quoteTransferRemote',
        args: [INCENTIV_CHAIN.id, recipient32, amount]
      });
      const feeWei = quotes.filter((q) => sameAddr(q.token, '0x0000000000000000000000000000000000000000')).reduce((a, q) => a + q.amount, 0n);
      return wrapResult('bridge-build-in-tx', { symbol: route.symbol, remoteChain: route.remoteChain, recipient, amountAtomic: amount.toString() }, {
        unsigned: true,
        source_chain_id: cfg.chainId,
        steps: [
          {
            step: 1,
            action: 'erc20_approve',
            to: route.remoteToken,
            value: '0',
            data: encodeFunctionData({ abi: ABIS.erc20, functionName: 'approve', args: [route.remoteRouter, amount] })
          },
          {
            step: 2,
            action: 'hyperlane_transfer_remote',
            to: route.remoteRouter,
            value: feeWei.toString(),
            data: encodeFunctionData({ abi: ABIS.hyperlaneRouter, functionName: 'transferRemote', args: [INCENTIV_CHAIN.id, recipient32, amount] })
          }
        ]
      }, [{ kind: 'rpc', url: cfg.rpcUrl, contract: route.remoteRouter }]);
    }
  ),

  ep(
    'build-out-userop',
    'Build Unsigned Smart-Account Bridge-Out Calldata',
    'Quotes Hyperlane bridge-out gas on Incentiv and returns unsigned executeBatch calldata for a smart account.',
    '2500',
    { type: 'object', properties: { symbol: { type: 'string' }, remoteChain: { type: 'string' }, recipient: { type: 'string' }, amountAtomic: { type: 'string' } }, required: ['recipient', 'amountAtomic'] },
    { symbol: 'USDC', remoteChain: 'base', recipient: SAMPLE_ADDR, amountAtomic: '1000000' },
    async (p) => {
      const route = findRoute(p.symbol || 'USDC', p.remoteChain || 'base');
      if (!route.incentivToken) throw new ValidationError(`No synthetic token for ${route.symbol} -> ${route.remoteChain}`);
      const recipient = getAddress(reqAddress(p, 'recipient'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const cfg = REMOTE_CHAINS[route.remoteChain];
      const recipient32 = pad(recipient.toLowerCase(), { size: 32 });
      const quotes = await readContractSafe(incentivClient, {
        address: route.incentivToken,
        abi: ABIS.hyperlaneRouter,
        functionName: 'quoteTransferRemote',
        args: [cfg.domain, recipient32, amount]
      });
      const feeWei = quotes.filter((q) => sameAddr(q.token, '0x0000000000000000000000000000000000000000')).reduce((a, q) => a + q.amount, 0n);
      const executeBatch = encodeFunctionData({
        abi: ABIS.account,
        functionName: 'executeBatch',
        args: [
          [route.incentivToken],
          [feeWei],
          [encodeFunctionData({ abi: ABIS.hyperlaneRouter, functionName: 'transferRemote', args: [cfg.domain, recipient32, amount] })]
        ]
      });
      return wrapResult('bridge-build-out-userop', { symbol: route.symbol, remoteChain: route.remoteChain, amountAtomic: amount.toString() }, {
        unsigned: true,
        cent_fee_wei: feeWei.toString(),
        execute_batch_calldata: executeBatch
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: route.incentivToken }]);
    }
  ),

  ep(
    'mailbox-status',
    'Hyperlane Mailbox On-Chain Status',
    'Reads localDomain(), message count(), and bytecode verification of Incentiv Hyperlane Mailbox.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const mb = CONTRACTS.hyperlaneMailbox.address;
      const [code, domain, nonce] = await Promise.all([
        incentivClient.getCode({ address: mb }),
        readContractSafe(incentivClient, { address: mb, abi: ABIS.hyperlaneMailbox, functionName: 'localDomain' }),
        readContractSafe(incentivClient, { address: mb, abi: ABIS.hyperlaneMailbox, functionName: 'nonce' })
      ]);
      return wrapResult('bridge-mailbox-status', {}, {
        mailbox: mb,
        has_code: Boolean(code && code !== '0x'),
        code_hash: code && code !== '0x' ? keccak256(code) : null,
        local_domain: Number(domain),
        dispatched_message_count: Number(nonce)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: mb }]);
    }
  ),

  ep(
    'token-parity',
    'Bridged Synthetic Token Supply & Code Audit',
    'Reads live totalSupply(), decimals(), symbol(), and bytecode hash across all 5 Hyperlane-bridged tokens on Incentiv.',
    '2000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const bridged = Object.values(CANONICAL_TOKENS).filter((t) => t.bridged);
      const items = await Promise.all(bridged.map(async (t) => {
        const [supply, sym, dec, code] = await Promise.all([
          readContractSafe(incentivClient, { address: t.address, abi: ABIS.erc20, functionName: 'totalSupply' }),
          readContractSafe(incentivClient, { address: t.address, abi: ABIS.erc20, functionName: 'symbol' }),
          readContractSafe(incentivClient, { address: t.address, abi: ABIS.erc20, functionName: 'decimals' }),
          incentivClient.getCode({ address: t.address })
        ]);
        const hash = code && code !== '0x' ? keccak256(code) : null;
        return {
          symbol: sym,
          address: t.address,
          decimals: Number(dec),
          total_supply_atomic: supply.toString(),
          total_supply_formatted: formatAtomic(supply, Number(dec), Math.min(Number(dec), 6)),
          code_hash_matches: hash === t.codeHash
        };
      }));
      return wrapResult('bridge-token-parity', {}, { tokens: items }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'cost-compare',
    'Compare Hyperlane Bridge-In Fees Across Chains',
    'Queries live quoteTransferRemote across Base, Arbitrum, Optimism, Polygon, and Ethereum for bridging a given USDC amount into Incentiv.',
    '3000',
    { type: 'object', properties: { amountAtomic: { type: 'string' }, recipient: { type: 'string' } } },
    { amountAtomic: '1000000', recipient: SAMPLE_ADDR },
    async (p) => {
      const amount = p.amountAtomic ? parseUint(p.amountAtomic, 'amountAtomic') : 1_000_000n;
      const recipient = getAddress(reqAddress(p, 'recipient', SAMPLE_ADDR));
      const recipient32 = pad(recipient.toLowerCase(), { size: 32 });
      const usdcRoutes = BRIDGE_ROUTES.filter((r) => r.symbol === 'USDC');
      const quotes = await Promise.all(usdcRoutes.map(async (r) => {
        try {
          const { cfg, client } = remoteClient(r.remoteChain);
          const q = await client.readContract({
            address: r.remoteRouter,
            abi: ABIS.hyperlaneRouter,
            functionName: 'quoteTransferRemote',
            args: [INCENTIV_CHAIN.id, recipient32, amount]
          });
          const fee = q.filter((x) => sameAddr(x.token, '0x0000000000000000000000000000000000000000')).reduce((a, x) => a + x.amount, 0n);
          return { remote_chain: cfg.name, chain_key: cfg.key, native_symbol: cfg.nativeSymbol, fee_wei: fee.toString(), fee_formatted: formatAtomic(fee, 18, 6), ok: true };
        } catch (e) {
          return { remote_chain: r.remoteChain, ok: false, error: String(e?.message || e).slice(0, 80) };
        }
      }));
      return wrapResult('bridge-cost-compare', { amountUsdc: formatAtomic(amount, 6, 6), recipient }, { quotes }, [
        { kind: 'multi-chain-rpc', chains: usdcRoutes.map((r) => r.remoteChain) }
      ]);
    }
  )
];
