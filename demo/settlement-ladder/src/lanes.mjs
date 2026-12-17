// Settlement lanes for the dry run. Only Stellar testnet is a REAL testnet settlement today (fresh friendbot-funded
// wallets). Every other lane is a clearly labelled LOCAL SIMULATED facilitator: no chain, no hash on any explorer.
const SIM_NOTE = {
  incentiv: 'Incentiv testnet: no funded testnet wallet/faucet access from the box yet',
  'incentiv-4337': 'ERC-4337 testnet bundler/paymaster not wired (no free keyless bundler with a funded account)',
  base: 'Base Sepolia faucets need a signed-in account; no testnet USDC on the fresh wallet',
  polygon: 'Polygon Amoy faucets need a signed-in account; no testnet funds on the fresh wallet',
  solana: 'Solana devnet RPC faucet returned 410 (closed); faucet.solana.com needs a sign-in',
};
let simBlock = 0;
const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function simulated(lane, chain, amountAtomic) {
  const t0 = Date.now();
  simBlock += 1;
  return { mode: 'simulated', lane, chain: chain.testnet + ' (simulated)', network: chain.caip2, hash: 'simulated:' + rnd(16), block: 'sim-' + simBlock,
    explorer: null, asset: 'sim-usdc', amount: String(amountAtomic), payer: 'sim-payer-ladder', payee: 'sim-payee-ladder', settlementTx: null,
    note: SIM_NOTE[lane] || 'simulated', ms: Date.now() - t0, checkSettlement: null };
}

let stellarCtx = null;
async function stellar() {
  if (stellarCtx) return stellarCtx;
  const fs = await import('node:fs');
  const f = (process.env.LADDER_SECURE_DIR || '/home/box/secure/settlement-ladder') + '/testnet-wallets.json';
  if (!fs.existsSync(f)) return (stellarCtx = { missing: true });
  const w = JSON.parse(fs.readFileSync(f, 'utf8'));
  const sdk = await import('@stellar/stellar-sdk');
  const server = new sdk.Horizon.Server('https://horizon-testnet.stellar.org');
  stellarCtx = { sdk, server, buyer: sdk.Keypair.fromSecret(w.stellar_testnet.buyer.secret), payee: w.stellar_testnet.payee.public, seq: null };
  return stellarCtx;
}
/** Pre-load the SDK and the testnet account so the first Stellar rung is not slowed by cold start. */
export async function warmStellar() { const c = await stellar(); if (!c.missing && !c.acct) c.acct = await c.server.loadAccount(c.buyer.publicKey()); return !c.missing; }
// Serialise Stellar submissions (one source account => sequence numbers must not collide).
let chainQ = Promise.resolve();
export function stellarTestnet(chain, amountAtomic, memo) {
  const run = async () => {
    const c = await stellar();
    if (c.missing) return { ...(await simulated('stellar', chain, amountAtomic)), note: 'no testnet wallet file; simulated' };
    const t0 = Date.now();
    const { sdk, server } = c;
    // Testnet stand-in value: the rung's USDC amount expressed as testnet XLM (7 dp). Not USDC, not real money.
    const xlm = (Number(amountAtomic) / 1e6).toFixed(7);
    // Reuse the cached Account (TransactionBuilder bumps its sequence); reload only on first use or after a failure.
    const acct = c.acct || (c.acct = await server.loadAccount(c.buyer.publicKey()));
    const tx = new sdk.TransactionBuilder(acct, { fee: '1000', networkPassphrase: sdk.Networks.TESTNET })
      .addOperation(sdk.Operation.payment({ destination: c.payee, asset: sdk.Asset.native(), amount: xlm }))
      .addMemo(sdk.Memo.text(memo.slice(0, 28))).setTimeout(30).build();
    tx.sign(c.buyer);
    let res;
    try { res = await server.submitTransaction(tx); } catch (e) { c.acct = null; throw e; }
    const hash = res.hash, ledger = res.ledger, stroops = String(Math.round(Number(xlm) * 1e7));
    return { mode: 'testnet', lane: 'stellar', chain: chain.testnet, network: chain.caip2, hash, block: ledger, explorer: 'https://stellar.expert/explorer/testnet/tx/' + hash,
      asset: 'stellar-native-xlm-testnet', amount: stroops, payer: c.buyer.publicKey(), payee: c.payee, settlementTx: hash,
      note: 'real Stellar testnet payment (testnet XLM stand-in for the rung amount; not USDC, not real money)', ms: Date.now() - t0,
      checkSettlement: async (facts) => {
        const r = await fetch('https://horizon-testnet.stellar.org/transactions/' + facts.settlement_tx + '/operations');
        if (!r.ok) return false;
        const ops = (await r.json())._embedded.records;
        return ops.some((o) => o.type === 'payment' && o.transaction_successful !== false && o.to === facts.payee && o.from === facts.payer && Math.round(Number(o.amount) * 1e7) === Number(facts.amount));
      } };
  };
  const p = chainQ.then(run, run); chainQ = p.catch(() => {}); return p;
}
