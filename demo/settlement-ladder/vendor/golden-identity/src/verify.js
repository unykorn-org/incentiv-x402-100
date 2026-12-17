// Verify a birth: calldata (offline) or a transaction (online) against the card, the tree and, if given, both signatures.
import { parseEventLogs } from 'viem';
import { eq, fromHex, toHex, utf8 } from './bytes.js';
import { keccak256, sha256 } from './hash.js';
import { jcs } from './jcs.js';
import { rootFromCalldata } from './birth.js';
import { METADATA_SET_EVENT, REGISTERED_EVENT, cardFromTokenUri } from './calldata.js';
import { verifyAttestation } from './dualsign.js';

const REGISTRY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';

/**
 * Offline: calldata hex -> checks. For a card of form A+attest, pass attestation plus the published public keys
 * ({ ed25519_hex, mldsa87_hex } as served at the card's publicKeys URL) and BOTH signature halves are verified.
 */
export function verifyCalldata(calldata, { attestation = null, keys = null } = {}) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  let r;
  try { r = rootFromCalldata(calldata); } catch (e) { add('decode register(string, MetadataEntry[]) calldata', false, e.message); return { ok: false, checks }; }
  add('decode register(string, MetadataEntry[]) calldata', true);
  if (!r.card) { for (const p of r.problems) add('card', false, p); return { ok: false, checks }; }
  add('card is canonical, schema-valid, no placeholders, metadata agrees with card', r.problems.length === 0 || !r.problems.some((p) => !/recomputed root/.test(p)), r.problems.filter((p) => !/recomputed root/.test(p)).join('; '));
  add('birthRoot recomputed from the calldata equals the birthRoot metadata', eq(r.root, r.onChainRoot), '0x' + toHex(r.root));
  const cardHash = keccak256(utf8(jcs(r.card)));
  add('card hash leaf equals keccak256(JCS(card))', toHex(r.leaves.find((l) => l.name === 'card_hash').valueHash) === toHex(cardHash));
  if (r.card.birth.form === 'A+attest') {
    if (!attestation || !keys) add('dual-signature attestation (card form A+attest)', false, 'pass --attestation <file> and --keys <pq-keys.json>');
    else {
      const rs = r.card.receiptSigning;
      add('pinned keys match the card (Ed25519 key and SHA-256 of the ML-DSA-87 key)', keys.ed25519_hex === rs.ed25519.publicKeyHex && toHex(sha256(fromHex(keys.mldsa87_hex))) === rs.mldsa87.publicKeySha256);
      add('attestation signs this card and this tree (rootA, cardHash)', attestation.rootA === toHex(r.rootA) && attestation.cardHash === toHex(cardHash));
      add('attestation hash equals the birthAttestationSha256 metadata', toHex(sha256(utf8(jcs(attestation)))) === toHex(r.entries.find((e) => e.key === 'birthAttestationSha256').value));
      const v = verifyAttestation(attestation, { ed25519Hex: keys.ed25519_hex, mldsa87Hex: keys.mldsa87_hex });
      add('Ed25519 signature', v.ed25519); add('ML-DSA-87 signature', v.mldsa87, v.reason ?? '');
    }
  } else if (attestation) add('attestation supplied but the card form is A (nothing signs this birth)', false);
  return { ok: checks.every((c) => c.ok), checks, root: '0x' + toHex(r.root), card: r.card };
}

/** Online: fetch the tx and receipt, then check the logs against the card and the tree. */
export async function verifyTx(client, hash, opts = {}) {
  const tx = await client.getTransaction({ hash });
  const receipt = await client.getTransactionReceipt({ hash });
  const base = verifyCalldata(tx.input, opts);
  const add = (name, ok, detail = '') => base.checks.push({ name, ok, detail });
  add('transaction succeeded', receipt.status === 'success');
  add('transaction went to the ERC-8004 IdentityRegistry on Base', tx.to?.toLowerCase() === REGISTRY.toLowerCase(), tx.to ?? '');
  if (base.card) add('sender is the owner named in the card', tx.from.toLowerCase() === base.card.birth.owner.toLowerCase(), tx.from);
  const reg = parseEventLogs({ abi: [REGISTERED_EVENT], logs: receipt.logs }).filter((l) => l.address.toLowerCase() === REGISTRY.toLowerCase());
  add('exactly one Registered event (one birth event)', reg.length === 1);
  if (reg.length === 1 && base.card) {
    add('Registered agentURI equals the card in the calldata', cardFromTokenUri(reg[0].args.agentURI) === jcs(base.card));
    add('Registered owner equals the card owner', reg[0].args.owner.toLowerCase() === base.card.birth.owner.toLowerCase());
    base.agentId = reg[0].args.agentId;
  }
  const md = parseEventLogs({ abi: [METADATA_SET_EVENT], logs: receipt.logs }).filter((l) => l.args.metadataKey === 'birthRoot');
  add('MetadataSet(birthRoot) log equals the recomputed root', md.length === 1 && base.root !== undefined && md[0].args.metadataValue.toLowerCase() === base.root);
  base.ok = base.checks.every((c) => c.ok);
  return base;
}
