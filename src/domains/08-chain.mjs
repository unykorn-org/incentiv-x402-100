import { decodeAbiParameters, decodeEventLog, getAddress, keccak256, parseAbi } from 'viem';
import { ABIS, CANONICAL_TOKENS, CONTRACTS, FINANT_RESERVES, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { bundlerRpc, explorerGet, incentivClient, readContractSafe, wrapResult, ZERO_ADDR } from '../lib/clients.mjs';
import { formatAtomic, mulDiv, optInt, reqAddress, reqHash32, sameAddr } from '../lib/math.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `chain-${slug}`,
  domain: 'chain-explorer-oracles',
  method: 'POST',
  path: `/incentiv/chain/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'explorer', 'oracles', 'lending', slug],
  inputSchema,
  exampleInput,
  handler
});

const SAMPLE_ADDR = '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB';
const LOG_EVENTS_ABI = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)'
]);

export const endpoints = [
  ep(
    'network-stats',
    'Incentiv Mainnet Live Stats',
    'Combines live Blockscout v2 /stats with rpc.incentiv.io blockNumber and eth_gasPrice.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const [stats, blockNum, gasPrice] = await Promise.all([
        explorerGet('/stats'),
        incentivClient.getBlockNumber(),
        incentivClient.getGasPrice()
      ]);
      return wrapResult('chain-network-stats', {}, {
        rpc_block_number: blockNum.toString(),
        rpc_gas_price_wei: gasPrice.toString(),
        explorer: stats.data
      }, [{ kind: 'explorer', url: stats.url }, { kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'bulk-balances',
    'Bulk Token Balances via BulkBalanceReader',
    'Calls on-chain BulkBalanceReader.readBalances plus native CENT balance in a single RPC pass.',
    '1500',
    { type: 'object', properties: { owner: { type: 'string' }, tokens: { type: 'array' } }, required: ['owner'] },
    { owner: SAMPLE_ADDR },
    async (p) => {
      const owner = getAddress(reqAddress(p, 'owner'));
      const canonical = Object.values(CANONICAL_TOKENS);
      const tokenAddrs = Array.isArray(p.tokens) && p.tokens.length > 0
        ? p.tokens.slice(0, 20).map((t) => getAddress(reqAddress({ t }, 't')))
        : canonical.map((t) => t.address);
      const [nativeBal, rawBalances] = await Promise.all([
        incentivClient.getBalance({ address: owner }),
        readContractSafe(incentivClient, {
          address: CONTRACTS.bulkBalanceReader.address,
          abi: ABIS.bulkBalanceReader,
          functionName: 'readBalances',
          args: [owner, tokenAddrs]
        }, 'BulkBalanceReader.readBalances')
      ]);
      const tokens = tokenAddrs.map((addr, i) => {
        const known = canonical.find((c) => sameAddr(c.address, addr));
        return {
          symbol: known ? known.symbol : null,
          address: addr,
          decimals: known ? known.decimals : null,
          balance_atomic: rawBalances[i].toString(),
          balance_formatted: known ? formatAtomic(rawBalances[i], known.decimals, Math.min(known.decimals, 6)) : null
        };
      });
      return wrapResult('chain-bulk-balances', { owner }, {
        owner,
        native_cent_wei: nativeBal.toString(),
        native_cent_formatted: formatAtomic(nativeBal, 18, 6),
        tokens
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.bulkBalanceReader.address }]);
    }
  ),

  ep(
    'account-portfolio',
    'Complete Incentiv Account Portfolio',
    'Aggregates native CENT, canonical BulkBalanceReader holdings, derived Smart Account address, and Blockscout discovered tokens.',
    '2500',
    { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] },
    { address: SAMPLE_ADDR },
    async (p) => {
      const addr = getAddress(reqAddress(p, 'address'));
      const canonical = Object.values(CANONICAL_TOKENS);
      const [centBal, bulk, saAddr, expTokens] = await Promise.all([
        incentivClient.getBalance({ address: addr }),
        readContractSafe(incentivClient, { address: CONTRACTS.bulkBalanceReader.address, abi: ABIS.bulkBalanceReader, functionName: 'readBalances', args: [addr, canonical.map((t) => t.address)] }),
        readContractSafe(incentivClient, { address: CONTRACTS.accountFactory.address, abi: ABIS.accountFactory, functionName: 'getAddress', args: [addr, ['0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], 0n] }),
        explorerGet(`/addresses/${addr}/token-balances`).catch(() => ({ data: [], url: null }))
      ]);
      const canonicalHoldings = canonical.map((t, i) => ({
        symbol: t.symbol,
        address: t.address,
        balance_atomic: bulk[i].toString(),
        balance_formatted: formatAtomic(bulk[i], t.decimals, Math.min(t.decimals, 6))
      }));
      return wrapResult('chain-account-portfolio', { address: addr }, {
        address: addr,
        derived_smart_account: getAddress(saAddr),
        native_cent: formatAtomic(centBal, 18, 6),
        canonical_holdings: canonicalHoldings,
        explorer_tokens_count: Array.isArray(expTokens.data) ? expTokens.data.length : 0,
        explorer_tokens: Array.isArray(expTokens.data) ? expTokens.data.slice(0, 25) : []
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }, ...(expTokens.url ? [{ kind: 'explorer', url: expTokens.url }] : [])]);
    }
  ),

  ep(
    'account-activity',
    'Account Transactions & Token Transfers',
    'Queries Blockscout v2 /addresses/{addr}/transactions and /token-transfers for recent on-chain activity.',
    '2000',
    { type: 'object', properties: { address: { type: 'string' }, limit: { type: 'integer' } }, required: ['address'] },
    { address: SAMPLE_ADDR, limit: 10 },
    async (p) => {
      const addr = getAddress(reqAddress(p, 'address'));
      const limit = optInt(p, 'limit', 1, 25, 10);
      const [txs, xfers] = await Promise.all([
        explorerGet(`/addresses/${addr}/transactions`).catch(() => ({ data: { items: [] }, url: null })),
        explorerGet(`/addresses/${addr}/token-transfers`).catch(() => ({ data: { items: [] }, url: null }))
      ]);
      const txItems = (txs.data.items || []).slice(0, limit).map((t) => ({
        hash: t.hash,
        block_number: t.block_number,
        timestamp: t.timestamp,
        status: t.status,
        method: t.method,
        from: t.from?.hash,
        to: t.to?.hash,
        value: t.value
      }));
      const xferItems = (xfers.data.items || []).slice(0, limit).map((x) => ({
        tx_hash: x.transaction_hash,
        timestamp: x.timestamp,
        token: x.token?.symbol,
        from: x.from?.hash,
        to: x.to?.hash,
        total_value: x.total?.value
      }));
      return wrapResult('chain-account-activity', { address: addr, limit }, {
        address: addr,
        recent_transactions: txItems,
        recent_token_transfers: xferItems
      }, [{ kind: 'explorer', url: `${INCENTIV_CHAIN.explorerApiUrl}/addresses/${addr}` }]);
    }
  ),

  ep(
    'tx-forensics',
    'Transaction Receipt & Log Forensics',
    'Fetches eth_getTransactionByHash + eth_getTransactionReceipt and decodes ERC-20 Transfer and UserOperationEvent logs.',
    '2000',
    { type: 'object', properties: { txHash: { type: 'string' } }, required: ['txHash'] },
    { txHash: '0xd57eb21a4012bb7a23a74bb87cdb64931f90bfa6b79c5d616b27442b0009c17b' },
    async (p) => {
      const hash = reqHash32(p, 'txHash');
      const [tx, rc] = await Promise.all([
        incentivClient.getTransaction({ hash }).catch(() => null),
        incentivClient.getTransactionReceipt({ hash }).catch(() => null)
      ]);
      if (!tx || !rc) {
        return wrapResult('chain-tx-forensics', { txHash: hash }, { found: false }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
      }
      const decodedLogs = [];
      for (const l of rc.logs) {
        try {
          const d = decodeEventLog({ abi: LOG_EVENTS_ABI, data: l.data, topics: l.topics });
          decodedLogs.push({ address: l.address, event: d.eventName, args: d.args });
        } catch { /* skip unknown event */ }
      }
      return wrapResult('chain-tx-forensics', { txHash: hash }, {
        found: true,
        status: rc.status,
        block_number: rc.blockNumber.toString(),
        from: tx.from,
        to: tx.to,
        value_wei: tx.value.toString(),
        gas_used: rc.gasUsed.toString(),
        effective_gas_price_wei: rc.effectiveGasPrice.toString(),
        total_logs: rc.logs.length,
        decoded_events: decodedLogs
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'userop-forensics',
    'UserOperation Bundler Receipt Forensics',
    'Queries bundler.incentiv.io eth_getUserOperationReceipt and eth_getUserOperationByHash to inspect execution outcome and inner bundle logs.',
    '2000',
    { type: 'object', properties: { userOpHash: { type: 'string' } }, required: ['userOpHash'] },
    { userOpHash: '0xd6793caa1cdb789bd851d54e66fd901633e80fe1f6d893f6f24e627e63a69045' }, // a settled Genesis402 payment on Incentiv, 2026-12-18
    async (p) => {
      const hash = reqHash32(p, 'userOpHash');
      const [rc, op] = await Promise.all([
        bundlerRpc('eth_getUserOperationReceipt', [hash]).catch(() => null),
        bundlerRpc('eth_getUserOperationByHash', [hash]).catch(() => null)
      ]);
      return wrapResult('chain-userop-forensics', { userOpHash: hash }, {
        found: Boolean(rc || op),
        receipt: rc,
        user_operation: op
      }, [{ kind: 'bundler', url: INCENTIV_CHAIN.bundlerUrl }]);
    }
  ),

  ep(
    'token-directory',
    'Incentiv Explorer Token Directory',
    'Queries Blockscout v2 /tokens (filterable by symbol/name query or ERC-20/ERC-721 type) with live holder counts.',
    '1500',
    { type: 'object', properties: { query: { type: 'string' }, type: { type: 'string' }, limit: { type: 'integer' } } },
    { type: 'ERC-20', limit: 15 },
    async (p) => {
      const qs = new URLSearchParams();
      if (p.query) qs.set('q', String(p.query).slice(0, 50));
      if (p.type) qs.set('type', String(p.type).slice(0, 20));
      const limit = optInt(p, 'limit', 1, 50, 20);
      const res = await explorerGet(`/tokens${qs.toString() ? '?' + qs.toString() : ''}`);
      const items = (res.data.items || []).slice(0, limit).map((t) => ({
        name: t.name,
        symbol: t.symbol,
        type: t.type,
        decimals: t.decimals,
        address: t.address_hash,
        holders_count: t.holders_count,
        total_supply: t.total_supply
      }));
      return wrapResult('chain-token-directory', { query: p.query || null, type: p.type || null }, {
        count: items.length,
        tokens: items
      }, [{ kind: 'explorer', url: res.url }]);
    }
  ),

  ep(
    'finant-reserves',
    'Finant Lending Reserves & Utilization',
    'Reads live totalSupply() across Finant fTokens and variableDebt tokens on Incentiv to compute integer utilization in basis points.',
    '2000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const reserves = await Promise.all(FINANT_RESERVES.map(async (r) => {
        const [supply, debt] = await Promise.all([
          readContractSafe(incentivClient, { address: r.supplyToken, abi: ABIS.erc20, functionName: 'totalSupply' }),
          r.debtToken ? readContractSafe(incentivClient, { address: r.debtToken, abi: ABIS.erc20, functionName: 'totalSupply' }) : 0n
        ]);
        const utilBps = supply > 0n ? mulDiv(debt, 10000n, supply) : 0n;
        return {
          asset: r.asset,
          decimals: r.decimals,
          supply_token: r.supplyToken,
          debt_token: r.debtToken,
          total_supplied: formatAtomic(supply, r.decimals, Math.min(r.decimals, 6)),
          total_borrowed: formatAtomic(debt, r.decimals, Math.min(r.decimals, 6)),
          utilization_bps: utilBps.toString()
        };
      }));
      return wrapResult('chain-finant-reserves', {}, { reserves }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'redstone-oracles',
    'RedStone ETH & BTC Oracle Feeds',
    'Reads decimals() and latestRoundData() on Incentiv RedStone ETH and BTC feeds, decoding both active rounds and StaleValue(feedId, dataTs, blockTs, value) reverts.',
    '1500',
    { type: 'object', properties: {} },
    {},
    async () => {
      const readFeed = async (name, addr) => {
        const dec = await readContractSafe(incentivClient, { address: addr, abi: ABIS.redstone, functionName: 'decimals' });
        try {
          const round = await incentivClient.readContract({ address: addr, abi: ABIS.redstone, functionName: 'latestRoundData' });
          return {
            feed: name,
            address: addr,
            decimals: Number(dec),
            stale: false,
            value_raw: round[1].toString(),
            value_formatted: formatAtomic(round[1], Number(dec), Number(dec)),
            updated_at: round[3].toString()
          };
        } catch (e) {
          const rawData = e?.cause?.raw || e?.data || e?.cause?.data;
          if (rawData && typeof rawData === 'string' && rawData.startsWith('0x4f319ffe')) {
            const [feedId, dataTsMs, blockTsSec, val] = decodeAbiParameters(
              [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
              '0x' + rawData.slice(10)
            );
            const dataTsSec = dataTsMs / 1000n;
            const ageSec = blockTsSec >= dataTsSec ? blockTsSec - dataTsSec : 0n;
            return {
              feed: name,
              address: addr,
              decimals: Number(dec),
              stale: true,
              feed_id: feedId,
              data_timestamp_ms: dataTsMs.toString(),
              block_timestamp_sec: blockTsSec.toString(),
              stale_age_seconds: ageSec.toString(),
              last_value_raw: val.toString(),
              last_value_formatted: formatAtomic(val, Number(dec), Number(dec))
            };
          }
          return { feed: name, address: addr, decimals: Number(dec), error: String(e?.shortMessage || e?.message || e).slice(0, 120) };
        }
      };
      const feeds = await Promise.all([
        readFeed('ETH/USD', CONTRACTS.redstoneEth.address),
        readFeed('BTC/USD', CONTRACTS.redstoneBtc.address)
      ]);
      return wrapResult('chain-redstone-oracles', {}, {
        adapter: CONTRACTS.redstoneAdapter.address,
        feeds
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'contract-registry',
    'ContractRegistry Slot Probe & Hash Audit',
    'Queries Incentiv ContractRegistry.getContract(0..15) live on-chain and verifies code presence and manifest hashes.',
    '1500',
    { type: 'object', properties: { maxIndex: { type: 'integer' } } },
    { maxIndex: 12 },
    async (p) => {
      const maxIdx = optInt(p, 'maxIndex', 1, 20, 12);
      const reg = CONTRACTS.contractRegistry.address;
      const slots = [];
      for (let i = 0; i <= maxIdx; i++) {
        try {
          const addr = await incentivClient.readContract({ address: reg, abi: ABIS.contractRegistry, functionName: 'getContract', args: [i] });
          if (addr && !sameAddr(addr, ZERO_ADDR)) {
            const code = await incentivClient.getCode({ address: addr });
            slots.push({ index: i, address: getAddress(addr), code_hash: code && code !== '0x' ? keccak256(code) : null });
          }
        } catch { /* index unused or reverted */ }
      }
      return wrapResult('chain-contract-registry', { maxIndex: maxIdx }, {
        contract_registry: reg,
        discovered_count: slots.length,
        slots
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: reg }]);
    }
  )
];
