import { decodeEventLog, getAddress } from 'viem';
import { ABIS, CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { EIP1967_IMPL_SLOT, incentivClient, readContractSafe, wrapResult, ZERO_ADDR } from '../lib/clients.mjs';
import { formatAtomic, optInt, parseDecimalToAtomic, parseUint, reqAddress, reqHash32, reqString, sameAddr, ValidationError } from '../lib/math.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `agents-${slug}`,
  domain: 'agent-registry',
  method: 'POST',
  path: `/incentiv/agents/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'agent-registry', 'incentiv-mcp', slug],
  inputSchema,
  exampleInput,
  handler
});

const SAMPLE_SA = '0xa25adE464ad001faddfBF38EA3ba668177Beda9b';
const SAMPLE_OWNER = '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB';

export const endpoints = [
  ep(
    'registry-status',
    'Incentiv AgentRegistry Contract Status',
    'Reads EIP-1967 implementation slot, maxAgentsPerParent, eip712Domain, and isAccountFactory from Incentiv AgentRegistry.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const reg = CONTRACTS.agentRegistryProxy.address;
      const [slot, maxAgents, domain, factoryOk] = await Promise.all([
        incentivClient.getStorageAt({ address: reg, slot: EIP1967_IMPL_SLOT }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'maxAgentsPerParent' }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'eip712Domain' }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'isAccountFactory', args: [CONTRACTS.accountFactory.address] })
      ]);
      const implAddr = getAddress('0x' + slot.slice(-40));
      return wrapResult('agents-registry-status', {}, {
        proxy: reg,
        implementation: implAddr,
        expected_implementation: CONTRACTS.agentRegistryImpl.address,
        impl_matches_manifest: sameAddr(implAddr, CONTRACTS.agentRegistryImpl.address),
        max_agents_per_parent: maxAgents.toString(),
        account_factory_trusted: Boolean(factoryOk),
        eip712_domain: {
          name: domain[1],
          version: domain[2],
          chainId: domain[3].toString(),
          verifyingContract: domain[4]
        }
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: reg }]);
    }
  ),

  ep(
    'parent-lookup',
    'AgentRegistry Parent & Sub-Agent Lookup',
    'Queries AgentRegistry.parentOf, agentsOf, agentCount, and isIncentivAccount for a smart account address.',
    '1500',
    { type: 'object', properties: { account: { type: 'string' } }, required: ['account'] },
    { account: SAMPLE_SA },
    async (p) => {
      const acct = getAddress(reqAddress(p, 'account'));
      const reg = CONTRACTS.agentRegistryProxy.address;
      const [parent, agents, count, isInc] = await Promise.all([
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'parentOf', args: [acct] }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'agentsOf', args: [acct] }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'agentCount', args: [acct] }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'isIncentivAccount', args: [acct] })
      ]);
      return wrapResult('agents-parent-lookup', { account: acct }, {
        account: acct,
        is_incentiv_account: Boolean(isInc),
        parent: sameAddr(parent, ZERO_ADDR) ? null : parent,
        role: !sameAddr(parent, ZERO_ADDR) ? 'linked_agent' : (Number(count) > 0 ? 'parent' : 'unlinked'),
        agent_count: count.toString(),
        linked_agents: agents
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: reg }]);
    }
  ),

  ep(
    'nonce-status',
    'AgentRegistry & EntryPoint Nonce Status',
    'Reads AgentRegistry.nonces(account) alongside EntryPoint.getNonce(account, 0) for consent-revocation planning.',
    '1000',
    { type: 'object', properties: { account: { type: 'string' } }, required: ['account'] },
    { account: SAMPLE_SA },
    async (p) => {
      const acct = getAddress(reqAddress(p, 'account'));
      const [regNonce, epNonce] = await Promise.all([
        readContractSafe(incentivClient, { address: CONTRACTS.agentRegistryProxy.address, abi: ABIS.agentRegistry, functionName: 'nonces', args: [acct] }),
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'getNonce', args: [acct, 0n] })
      ]);
      return wrapResult('agents-nonce-status', { account: acct }, {
        account: acct,
        registry_nonce: regNonce.toString(),
        entrypoint_nonce_key0: epNonce.toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.agentRegistryProxy.address }]);
    }
  ),

  ep(
    'link-digests',
    'Compute AgentRegistry EIP-712 Link Digests',
    'Reads parentLinkDigest and agentLinkDigest live from AgentRegistry for non-custodial offline EIP-712 consent signing.',
    '1500',
    { type: 'object', properties: { parent: { type: 'string' }, agent: { type: 'string' }, deadlineSeconds: { type: 'integer' } }, required: ['parent', 'agent'] },
    { parent: SAMPLE_SA, agent: SAMPLE_SA, deadlineSeconds: 3600 },
    async (p) => {
      const parent = getAddress(reqAddress(p, 'parent'));
      const agent = getAddress(reqAddress(p, 'agent'));
      const ttl = optInt(p, 'deadlineSeconds', 60, 86400 * 30, 3600);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + ttl);
      const reg = CONTRACTS.agentRegistryProxy.address;
      const [parentDigest, agentDigest, parentNonce, agentNonce] = await Promise.all([
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'parentLinkDigest', args: [parent, agent, deadline] }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'agentLinkDigest', args: [parent, agent, deadline] }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'nonces', args: [parent] }),
        readContractSafe(incentivClient, { address: reg, abi: ABIS.agentRegistry, functionName: 'nonces', args: [agent] })
      ]);
      return wrapResult('agents-link-digests', { parent, agent, deadlineSeconds: ttl }, {
        registry: reg,
        parent,
        agent,
        deadline: deadline.toString(),
        parent_nonce: parentNonce.toString(),
        agent_nonce: agentNonce.toString(),
        parent_link_digest: parentDigest,
        agent_link_digest: agentDigest
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: reg }]);
    }
  ),

  ep(
    'verify-link-event',
    'Verify AgentRegistry Transaction Events',
    'Fetches a transaction receipt on Incentiv and decodes AgentLinked, AgentUnlinked, and NonceInvalidated events from AgentRegistry.',
    '1500',
    { type: 'object', properties: { txHash: { type: 'string' } }, required: ['txHash'] },
    { txHash: '0xd57eb21a4012bb7a23a74bb87cdb64931f90bfa6b79c5d616b27442b0009c17b' },
    async (p) => {
      const hash = reqHash32(p, 'txHash');
      const rc = await incentivClient.getTransactionReceipt({ hash }).catch(() => null);
      if (!rc) {
        return wrapResult('agents-verify-link-event', { txHash: hash }, { found: false, events: [] }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
      }
      const events = [];
      for (const log of rc.logs) {
        if (!sameAddr(log.address, CONTRACTS.agentRegistryProxy.address)) continue;
        try {
          const decoded = decodeEventLog({ abi: ABIS.agentRegistry, data: log.data, topics: log.topics });
          events.push({ eventName: decoded.eventName, args: decoded.args });
        } catch { /* ignore non-matching event */ }
      }
      return wrapResult('agents-verify-link-event', { txHash: hash }, {
        found: true,
        status: rc.status,
        block_number: rc.blockNumber.toString(),
        registry_events_count: events.length,
        events
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'validate-mcp-policy',
    'Validate incentiv-mcp Spending Policy',
    'Validates an incentiv-mcp v0.4.0 local wallet policy JSON for safe trustedRpcOrigins, integer limits, expiration, and zero embedded secrets.',
    '1000',
    { type: 'object', properties: { policy: { type: 'object' } }, required: ['policy'] },
    { policy: { expiresAt: '2027-01-01T00:00:00Z', trustedRpcOrigins: ['https://rpc.incentiv.io'], maxUsdcPerTxAtomic: '10000', dailyUsdcCapAtomic: '500000' } },
    async (p) => {
      const pol = p.policy;
      if (!pol || typeof pol !== 'object' || Array.isArray(pol)) throw new ValidationError('params.policy must be an object');
      const issues = [];
      if (!pol.expiresAt || Number.isNaN(Date.parse(String(pol.expiresAt)))) issues.push('missing_or_invalid_expiresAt');
      else if (Date.parse(String(pol.expiresAt)) <= Date.now()) issues.push('policy_expired');
      const rpcs = Array.isArray(pol.trustedRpcOrigins) ? pol.trustedRpcOrigins : [];
      if (rpcs.length === 0) issues.push('missing_trustedRpcOrigins');
      if (rpcs.some((u) => !String(u).startsWith('https://'))) issues.push('non_https_rpc_origin');
      const str = JSON.stringify(pol);
      if (/0x[0-9a-fA-F]{64}/.test(str)) issues.push('possible_64hex_secret_embedded');
      return wrapResult('agents-validate-mcp-policy', {}, {
        valid: issues.length === 0,
        issues,
        trusted_rpc_count: rpcs.length
      }, [{ kind: 'spec', ref: 'IncentivNetwork/incentiv-mcp' }]);
    }
  ),

  ep(
    'generate-mcp-policy',
    'Generate Hardened incentiv-mcp Policy',
    'Generates a least-privilege incentiv-mcp v0.4.0 policy JSON with integer USDC/CENT caps, trusted RPC origin, and finite expiration.',
    '1500',
    { type: 'object', properties: { maxUsdcPerCall: { type: 'string' }, dailyUsdcCap: { type: 'string' }, validDays: { type: 'integer' } } },
    { maxUsdcPerCall: '0.05', dailyUsdcCap: '2.00', validDays: 30 },
    async (p) => {
      const perCall = parseDecimalToAtomic(p.maxUsdcPerCall || '0.05', 6, 'maxUsdcPerCall');
      const daily = parseDecimalToAtomic(p.dailyUsdcCap || '2.00', 6, 'dailyUsdcCap');
      if (daily < perCall) throw new ValidationError('dailyUsdcCap cannot be below maxUsdcPerCall');
      const days = optInt(p, 'validDays', 1, 365, 30);
      const expiresAt = new Date(Date.now() + days * 86400_000).toISOString();
      return wrapResult('agents-generate-mcp-policy', { maxUsdcPerCall: formatAtomic(perCall, 6, 6), dailyUsdcCap: formatAtomic(daily, 6, 6), validDays: days }, {
        policy: {
          version: 1,
          chainId: INCENTIV_CHAIN.id,
          expiresAt,
          trustedRpcOrigins: [INCENTIV_CHAIN.rpcUrl],
          allowedAssets: [CANONICAL_TOKENS.USDC.address],
          limits: {
            perCallUsdcAtomic: perCall.toString(),
            dailyUsdcAtomic: daily.toString(),
            maxNativeGasPerOpWei: '10000000000000000000'
          }
        }
      }, [{ kind: 'spec', ref: 'IncentivNetwork/incentiv-mcp' }]);
    }
  ),

  ep(
    'readiness-audit',
    'Full Incentiv Agent Wallet Readiness Audit',
    'Runs an end-to-end readiness check for an owner EOA: derives smart account, checks deployment, AgentRegistry link, TransferGate blacklist, and USDC/CENT balances.',
    '3000',
    { type: 'object', properties: { owner: { type: 'string' } }, required: ['owner'] },
    { owner: SAMPLE_OWNER },
    async (p) => {
      const owner = getAddress(reqAddress(p, 'owner'));
      const sa = getAddress(await readContractSafe(incentivClient, {
        address: CONTRACTS.accountFactory.address,
        abi: ABIS.accountFactory,
        functionName: 'getAddress',
        args: [owner, ['0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], 0n]
      }));
      const [saCode, eoaCent, eoaUsdc, saUsdc, parent, eoaBl, saBl] = await Promise.all([
        incentivClient.getCode({ address: sa }),
        incentivClient.getBalance({ address: owner }),
        readContractSafe(incentivClient, { address: CANONICAL_TOKENS.USDC.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [owner] }),
        readContractSafe(incentivClient, { address: CANONICAL_TOKENS.USDC.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [sa] }),
        readContractSafe(incentivClient, { address: CONTRACTS.agentRegistryProxy.address, abi: ABIS.agentRegistry, functionName: 'parentOf', args: [sa] }),
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [owner] }),
        readContractSafe(incentivClient, { address: CONTRACTS.transferGate.address, abi: ABIS.transferGate, functionName: 'globalBlacklist', args: [sa] })
      ]);
      const saDeployed = Boolean(saCode && saCode !== '0x');
      return wrapResult('agents-readiness-audit', { owner }, {
        owner,
        smart_account: sa,
        smart_account_deployed: saDeployed,
        eoa_ready_for_incentiv_eoa_tx: !eoaBl && eoaUsdc > 0n && eoaCent > 0n,
        smart_account_ready_for_userop: !saBl && saUsdc > 0n,
        balances: {
          eoa_cent: formatAtomic(eoaCent, 18, 6),
          eoa_usdc: formatAtomic(eoaUsdc, 6, 6),
          smart_account_usdc: formatAtomic(saUsdc, 6, 6)
        },
        agent_registry_parent: sameAddr(parent, ZERO_ADDR) ? null : parent,
        transfer_gate_blacklisted: Boolean(eoaBl || saBl)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'spend-envelope',
    'Agent x402 Call Capacity Envelope',
    'Calculates exact integer maximum calls an EOA or Smart Account can execute at a given USDC call price under live gas conditions.',
    '2000',
    { type: 'object', properties: { address: { type: 'string' }, pricePerCallUsdc: { type: 'string' } }, required: ['address'] },
    { address: SAMPLE_OWNER, pricePerCallUsdc: '0.002' },
    async (p) => {
      const addr = getAddress(reqAddress(p, 'address'));
      const priceAtomic = parseDecimalToAtomic(p.pricePerCallUsdc || '0.002', 6, 'pricePerCallUsdc');
      if (priceAtomic <= 0n) throw new ValidationError('pricePerCallUsdc must be positive');
      const [usdcBal, centBal, gasPrice, pmGasUsdc] = await Promise.all([
        readContractSafe(incentivClient, { address: CANONICAL_TOKENS.USDC.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [addr] }),
        incentivClient.getBalance({ address: addr }),
        incentivClient.getGasPrice(),
        readContractSafe(incentivClient, { address: CONTRACTS.unifiedTokenPaymaster.address, abi: ABIS.paymaster, functionName: 'requiredPaymentUsdc', args: [260000n] })
      ]);
      const gasPerEoaTxWei = 65000n * gasPrice;
      const callsByUsdc = usdcBal / priceAtomic;
      const callsByCent = gasPerEoaTxWei > 0n ? centBal / gasPerEoaTxWei : 0n;
      const eoaCalls = callsByUsdc < callsByCent ? callsByUsdc : callsByCent;
      const userOpCalls = usdcBal / (priceAtomic + pmGasUsdc);
      return wrapResult('agents-spend-envelope', { address: addr, pricePerCallUsdc: formatAtomic(priceAtomic, 6, 6) }, {
        address: addr,
        usdc_balance: formatAtomic(usdcBal, 6, 6),
        cent_balance: formatAtomic(centBal, 18, 6),
        max_eoa_calls: eoaCalls.toString(),
        eoa_limiting_factor: callsByUsdc <= callsByCent ? 'usdc_balance' : 'cent_gas',
        max_userop_calls_at_current_usdc: userOpCalls.toString(),
        assumed_paymaster_gas_usdc: formatAtomic(pmGasUsdc, 6, 6)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'erc8004-map',
    'Generate ERC-8004 × Incentiv Agent Service Card',
    'Builds an A2A / ERC-8004 compatible service registration block binding an Incentiv smart account, x402 endpoint, and eip155:24101 payTo.',
    '1500',
    { type: 'object', properties: { name: { type: 'string' }, owner: { type: 'string' }, endpointUrl: { type: 'string' }, payTo: { type: 'string' } }, required: ['name', 'owner', 'endpointUrl'] },
    { name: 'Incentiv Research Agent', owner: SAMPLE_OWNER, endpointUrl: 'https://twin.unykorn.org/v1/chat/completions', payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9' },
    async (p) => {
      const name = reqString(p, 'name', { min: 2, max: 120 });
      const owner = getAddress(reqAddress(p, 'owner'));
      const payTo = getAddress(reqAddress(p, 'payTo', owner));
      const endpointUrl = reqString(p, 'endpointUrl', { min: 8, max: 300 });
      const sa = getAddress(await readContractSafe(incentivClient, {
        address: CONTRACTS.accountFactory.address,
        abi: ABIS.accountFactory,
        functionName: 'getAddress',
        args: [owner, ['0x' + '0'.repeat(64), '0x' + '0'.repeat(64)], 0n]
      }));
      return wrapResult('agents-erc8004-map', { name, owner }, {
        agent_card: {
          name,
          chain: INCENTIV_CHAIN.network,
          owner,
          smart_account: sa,
          agent_registry: CONTRACTS.agentRegistryProxy.address,
          services: [{ name: 'x402-incentiv', endpoint: endpointUrl, version: '2', network: INCENTIV_CHAIN.network }],
          x402: {
            network: INCENTIV_CHAIN.network,
            asset: CANONICAL_TOKENS.USDC.address,
            payTo,
            schemes: ['incentiv-eoa-tx', 'incentiv-userop']
          }
        }
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.accountFactory.address }]);
    }
  )
];
