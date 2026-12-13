import { createPublicClient, http } from 'viem';
import { INCENTIV_CHAIN, REMOTE_CHAINS, ABIS, CANONICAL_TOKENS } from '../registry/mainnet.mjs';
import { UpstreamError, ValidationError, resolveKnownTokenInput, sha256Evidence, toJsonSafe } from './math.mjs';

export const ZERO32 = '0x' + '0'.repeat(64);
export const ZERO_ADDR = '0x' + '0'.repeat(40);
export const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

const incentivTransport = http(INCENTIV_CHAIN.rpcUrl, { timeout: 18000 });
export const incentivClient = createPublicClient({ transport: incentivTransport });

const REMOTE_CLIENTS = new Map();
export function remoteClient(chainKey) {
  const cfg = REMOTE_CHAINS[String(chainKey || '').toLowerCase()];
  if (!cfg) throw new ValidationError(`Unsupported remote chain "${chainKey}"`);
  if (!REMOTE_CLIENTS.has(cfg.key)) {
    REMOTE_CLIENTS.set(cfg.key, { cfg, client: createPublicClient({ transport: http(cfg.rpcUrl, { timeout: 18000 }) }) });
  }
  return REMOTE_CLIENTS.get(cfg.key);
}

export async function rpcRaw(method, params = [], url = INCENTIV_CHAIN.rpcUrl) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(18000)
    });
  } catch (e) {
    throw new UpstreamError(`RPC unreachable (${url})`, String(e?.message || e));
  }
  const json = await res.json().catch(() => null);
  if (!json) throw new UpstreamError(`RPC returned invalid JSON (${url})`);
  if (json.error) throw new UpstreamError(`RPC ${method} error: ${json.error.message || JSON.stringify(json.error)}`, json.error);
  return json.result;
}

export async function bundlerRpc(method, params = []) {
  return rpcRaw(method, params, INCENTIV_CHAIN.bundlerUrl);
}

const EXPLORER_CACHE = new Map();
export async function explorerGet(pathSuffix, ttlMs = 30000) {
  const url = `${INCENTIV_CHAIN.explorerApiUrl}${pathSuffix.startsWith('/') ? '' : '/'}${pathSuffix}`;
  const hit = EXPLORER_CACHE.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return { data: hit.data, url, cached: true };
  let res;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new UpstreamError('Incentiv Explorer API unreachable', String(e?.message || e));
  }
  if (!res.ok) {
    throw new UpstreamError(`Incentiv Explorer returned HTTP ${res.status}`, pathSuffix);
  }
  const data = await res.json().catch(() => { throw new UpstreamError('Incentiv Explorer returned invalid JSON'); });
  EXPLORER_CACHE.set(url, { at: Date.now(), data });
  if (EXPLORER_CACHE.size > 200) EXPLORER_CACHE.delete(EXPLORER_CACHE.keys().next().value);
  return { data, url, cached: false };
}

export async function facilitatorGet(pathSuffix) {
  const url = `${INCENTIV_CHAIN.facilitatorUrl}${pathSuffix.startsWith('/') ? '' : '/'}${pathSuffix}`;
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new UpstreamError('Incentiv x402 facilitator unreachable', String(e?.message || e));
  }
  const ms = Date.now() - t0;
  const json = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, ms, json, url };
}

export async function resolveToken(input) {
  const base = resolveKnownTokenInput(input);
  if (base.decimals !== null && base.symbol !== null) return base;
  try {
    const [symbol, decimals, name] = await Promise.all([
      incentivClient.readContract({ address: base.address, abi: ABIS.erc20, functionName: 'symbol' }),
      incentivClient.readContract({ address: base.address, abi: ABIS.erc20, functionName: 'decimals' }),
      incentivClient.readContract({ address: base.address, abi: ABIS.erc20, functionName: 'name' }).catch(() => 'ERC20')
    ]);
    return { symbol, name, address: base.address, decimals: Number(decimals), bridged: false };
  } catch (e) {
    throw new ValidationError(`Could not read ERC-20 metadata at ${base.address}`, String(e?.message || e));
  }
}

export async function readContractSafe(client, params, label = 'contract call') {
  try {
    return await client.readContract(params);
  } catch (e) {
    throw new UpstreamError(`${label} failed on chain`, String(e?.shortMessage || e?.message || e));
  }
}

export function wrapResult(endpointId, params, data, sources = [], note = 'Non-custodial live Incentiv Mainnet (24101) read/builder.') {
  const cleanData = toJsonSafe(data);
  const cleanParams = toJsonSafe(params || {});
  return {
    endpoint: endpointId,
    network: INCENTIV_CHAIN.network,
    chain_id: INCENTIV_CHAIN.id,
    non_custodial: true,
    generated_at: new Date().toISOString(),
    params: cleanParams,
    data: cleanData,
    sources,
    evidence_hash: sha256Evidence(cleanData),
    note
  };
}

export function listCanonicalTokens() {
  return Object.values(CANONICAL_TOKENS);
}
