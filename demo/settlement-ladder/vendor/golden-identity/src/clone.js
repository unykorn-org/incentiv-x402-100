// The clone flow: per agent -> fresh owner wallet, fresh entropy draw, fresh birth root, card + calldata, dry run.
// Default is DRY-RUN. Broadcasting needs --broadcast AND a sign-off (see gate.js). Nothing here has ever been broadcast by the author.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deriveBirth } from './birth.js';
import { drawAgentEntropy } from './entropy/index.js';
import { entropyPolicyFor } from './entropy-policy.js';
import { createOwnerWallet, loadOwnerAccount } from './wallet.js';
import { dryRunRegister, publicClientFor, walletFor } from './chain.js';
import { assertBroadcastAllowed } from './gate.js';
import { RefusalError } from './placeholders.js';
import { toHex } from './bytes.js';
import { jcs } from './jcs.js';
import { perRootPlan, batchPlan } from './anchor.js';
import { parseEventLogs } from 'viem';
import { REGISTERED_EVENT, REGISTRY_ABI } from './calldata.js';

const hexRoot = (u) => '0x' + toHex(u);
const big = (v) => (typeof v === 'bigint' ? v.toString() : v);

export async function cloneAgents({ agents, shared, flags = {}, providers, client, outDir = 'out', env = process.env, now = () => new Date(), keyDir }) {
  const results = [];
  const registry = shared.registry.address;
  const broadcast = !!flags.broadcast;
  if (broadcast) assertBroadcastAllowed({ broadcast, env, signoffFile: flags.signoffFile }); // throws before anything happens
  mkdirSync(outDir, { recursive: true });
  const rpcClient = client ?? (flags.offline ? null : publicClientFor(shared.base.rpc));
  for (const input of agents) {
    const agent = { ...input };
    const res = { slug: agent.slug, status: 'pending' };
    try {
      // 1. owner wallet: a fresh one unless the agent pins an existing key file (the golden owner was created in advance)
      let account = null;
      if (agent.ownerKeyFile) { account = loadOwnerAccount(agent.ownerKeyFile); agent.owner = account.address; }
      else if (flags.noWallet) { agent.owner = agent.owner ?? '0x000000000000000000000000000000000000dEaD'; res.walletNote = 'no wallet created (--no-wallet): address is a stand-in, estimate only'; }
      else { const w = createOwnerWallet(agent.slug, keyDir); agent.owner = w.address; res.keyFile = w.file; account = loadOwnerAccount(w.file); }
      // 2. timestamp
      agent.declaredBirthTime = agent.declaredBirthTime ?? Math.floor(now().getTime() / 1000);
      // 3. fresh entropy (refuses classical for quantumNative unless --allow-classical-entropy)
      const entropy = flags.entropyRecord
        ? flags.entropyRecord
        : await (async () => { const pol = entropyPolicyFor(agent, { provider: flags.provider, allowClassicalEntropy: flags.allowClassicalEntropy }); return drawAgentEntropy({ agent, suite: shared.suite, providers, providerId: pol.providerId, allowClassical: pol.allowClassical, bits: flags.bits }); })();
      // 4. card, leaves, root, calldata
      const b = deriveBirth({ shared, agent, entropy });
      res.owner = agent.owner; res.birthRoot = hexRoot(b.root); res.calldataBytes = (b.calldata.length - 2) / 2; res.entropyLabel = entropy.label;
      writeFileSync(join(outDir, agent.slug + '.birth.json'), JSON.stringify({ slug: agent.slug, owner: agent.owner, birthRoot: res.birthRoot, form: b.form, cardHash: hexRoot(b.leaves.find((l) => l.name === 'card_hash').valueHash), declaredBirthTime: agent.declaredBirthTime, registry, calldata: b.calldata, tokenURI: b.tokenURI, leaves: b.leaves.map((l) => ({ name: l.name, label: hexRoot(l.label), valueHash: hexRoot(l.valueHash), leaf: hexRoot(l.leaf), proof: l.proof.map(hexRoot) })), entropyRecord: entropy.record }, null, 2) + '\n');
      writeFileSync(join(outDir, agent.slug + '.card.json'), b.cardJcs + '\n');
      // 5. dry run: eth_call + estimateGas
      if (rpcClient) {
        const d = await dryRunRegister({ client: rpcClient, from: agent.owner, to: registry, data: b.calldata });
        res.dryRun = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, big(v)]));
        res.status = 'dry-run-ok';
        if (broadcast) {
          const bal = await rpcClient.getBalance({ address: agent.owner });
          if (bal < d.neededWei) throw new Error('owner ' + agent.owner + ' holds ' + bal + ' wei; needs at least ' + d.neededWei + ' (2x the estimated cost). Fund it, then run again.');
          const wallet = walletFor(account, shared.base.rpc);
          const hash = await wallet.sendTransaction({ to: registry, data: b.calldata, gas: (d.gas * 12n) / 10n, maxFeePerGas: d.maxFeePerGas * 2n, maxPriorityFeePerGas: 10_000_000n });
          const receipt = await rpcClient.waitForTransactionReceipt({ hash });
          const reg = parseEventLogs({ abi: [REGISTERED_EVENT], logs: receipt.logs });
          res.txHash = hash; res.block = big(receipt.blockNumber); res.agentId = big(reg[0]?.args.agentId);
          res.readback = {
            tokenURIMatches: (await rpcClient.readContract({ address: registry, abi: REGISTRY_ABI, functionName: 'tokenURI', args: [reg[0].args.agentId] })) === b.tokenURI,
            ownerIsOwner: (await rpcClient.readContract({ address: registry, abi: REGISTRY_ABI, functionName: 'ownerOf', args: [reg[0].args.agentId] })).toLowerCase() === agent.owner.toLowerCase(),
          };
          res.status = 'broadcast';
        }
      } else res.status = 'built-offline';
    } catch (e) {
      res.status = e instanceof RefusalError ? 'refused' : 'error';
      res.error = e.message;
      if (e instanceof RefusalError) res.problems = e.problems;
      if (broadcast) { results.push(res); break; } // never continue a live batch past a failure
    }
    results.push(res);
  }
  const ok = results.filter((r) => r.birthRoot);
  const un = shared.unyRecordChain;
  const plan = { perRoot: perRootPlan(un.batchRegistry, un.stream, ok.map((r) => ({ slug: r.slug, birthRoot: r.birthRoot }))) };
  if (ok.length > 1) plan.batch = batchPlan(un.batchRegistry, un.stream, ok.map((r) => ({ slug: r.slug, birthRoot: r.birthRoot })));
  writeFileSync(join(outDir, 'anchor-plan.json'), JSON.stringify({ chain: 'chain.unykorn.ai (UnyKorn Record Chain)', note: 'for the anchor operator; nothing here is sent', ...plan }, null, 2) + '\n');
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  return results;
}
export { jcs };
