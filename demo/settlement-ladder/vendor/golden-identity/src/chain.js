// Chain access: Base for the mint, the UnyKorn Record Chain gateway for read-only anchor checks.
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, serializeTransaction } from 'viem';
import { REGISTRY_ABI } from './calldata.js';

export const baseChain = (rpc) => defineChain({ id: 8453, name: 'Base', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
export const publicClientFor = (rpc, transport) => createPublicClient({ chain: baseChain(rpc), transport: transport ?? http(rpc) });
const L1_ORACLE = '0x420000000000000000000000000000000000000F';
const L1_ABI = parseAbi(['function getL1Fee(bytes) view returns (uint256)']);

/** Dry run: eth_call (simulate register) + eth_estimateGas + live gas price + L1 data fee. Sends nothing. */
export async function dryRunRegister({ client, from, to, data }) {
  const out = { from, to, calldataBytes: (data.length - 2) / 2 };
  await client.call({ account: from, to, data }); // throws if the registry would revert
  out.callOk = true;
  out.gas = await client.estimateGas({ account: from, to, data });
  const fees = await client.estimateFeesPerGas();
  out.maxFeePerGas = fees.maxFeePerGas; out.gasPrice = (await client.getGasPrice());
  out.l1Fee = null;
  try {
    const raw = serializeTransaction({ chainId: 8453, type: 'eip1559', to, data, nonce: 0, gas: out.gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas ?? 0n, value: 0n });
    out.l1Fee = await client.readContract({ address: L1_ORACLE, abi: L1_ABI, functionName: 'getL1Fee', args: [raw] });
  } catch { out.l1Fee = null; }
  const l1 = out.l1Fee ?? 0n;
  out.costWei = out.gas * out.gasPrice + l1;
  out.neededWei = out.costWei * 2n; // fund at least 2x
  return out;
}

export function walletFor(account, rpc, transport) {
  return createWalletClient({ account, chain: baseChain(rpc), transport: transport ?? http(rpc) });
}
export { REGISTRY_ABI };
