// The birth tree. Same code path builds the leaves when generating and when recomputing from calldata.
import { keccak256, sha256 } from './hash.js';
import { concat, eq, fromHex, leftPad32, toHex, u64be, utf8 } from './bytes.js';
import { jcs } from './jcs.js';
import { buildCard, cardBytes, validateCard } from './card.js';
import { buildTree, labelHash, leafHash, proofFor } from './merkle.js';
import { decodeRegister, encodeRegister, tokenUriFor, cardFromTokenUri } from './calldata.js';
import { findProblems, RefusalError } from './placeholders.js';

export const DOMAIN = 'g402.birth.v1';
export const LEAF_NAMES = ['ed25519_pubkey', 'mldsa87_pubkey_sha256', 'suite', 'card_hash', 'owner', 'declared_birth_time',
  'registry_binding', 'verifier_binding', 'pq_keys_url', 'entropy_record'];
const ATTEST_LEAF = 'birth_attestation';

/** The bytes whose keccak256 is each leaf's value hash. ctx = { entropyRecordSha256: Uint8Array(32), entropyLabel, attestationSha256? } */
export function leafValueBytes(card, ctx) {
  const rs = card.receiptSigning;
  const [, chain, registry] = card.birth.registry.split(':');
  const v = {
    ed25519_pubkey: fromHex(rs.ed25519.publicKeyHex),
    mldsa87_pubkey_sha256: fromHex(rs.mldsa87.publicKeySha256),
    suite: utf8(rs.suite),
    card_hash: cardBytes(card),
    owner: fromHex(card.birth.owner),
    declared_birth_time: u64be(card.birth.declaredBirthTime),
    registry_binding: concat(leftPad32(u64be(BigInt(chain))), leftPad32(fromHex(registry))),
    verifier_binding: utf8(rs.verifier.kit + '@' + rs.verifier.commit),
    pq_keys_url: utf8(rs.publicKeys),
    entropy_record: utf8(ctx.entropyLabel + '\n' + toHex(ctx.entropyRecordSha256)),
  };
  if (card.birth.form === 'A+attest') v[ATTEST_LEAF] = ctx.attestationSha256;
  return v;
}

export function buildLeaves(card, ctx) {
  const vals = leafValueBytes(card, ctx);
  const names = card.birth.form === 'A+attest' ? [...LEAF_NAMES, ATTEST_LEAF] : LEAF_NAMES;
  const leaves = names.map((name) => {
    const label = labelHash(DOMAIN, name);
    const valueHash = keccak256(vals[name]);
    return { name, label, valueHash, leaf: leafHash(label, valueHash) };
  });
  const tree = buildTree(leaves.map((l) => l.leaf));
  leaves.forEach((l, i) => { l.proof = proofFor(tree, i); });
  // rootA = tree over leaves 1..10 only (what the optional dual-signed attestation signs)
  const rootA = card.birth.form === 'A+attest' ? buildTree(leaves.slice(0, LEAF_NAMES.length).map((l) => l.leaf)).root : tree.root;
  return { leaves, root: tree.root, rootA };
}

export function metadataEntries(card, root, ctx) {
  const e = [
    { key: 'birthRoot', value: root },
    { key: 'birthRootForm', value: utf8(card.birth.form) },
    { key: 'receiptSuite', value: utf8(card.receiptSigning.suite) },
    { key: 'receiptSigningMode', value: utf8(card.receiptSigning.mode) },
    { key: 'pqKeysUrl', value: utf8(card.receiptSigning.publicKeys) },
    { key: 'mldsa87PublicKeySha256', value: utf8(card.receiptSigning.mldsa87.publicKeySha256) },
    { key: 'entropyRecordSha256', value: ctx.entropyRecordSha256 },
    { key: 'entropyLabel', value: utf8(ctx.entropyLabel) },
  ];
  if (card.birth.form === 'A+attest') e.push({ key: 'birthAttestationSha256', value: ctx.attestationSha256 });
  return e;
}

/**
 * Derive everything for one agent, or throw RefusalError listing every blocking field.
 * input: { shared, agent, entropy: { record, label, quantum, classicalOverride? } | null, attestation?: object }
 */
// Vault/ERC-8004 owner wallet 0xFCc1...3cb3 is valid for agent.owner (#95721 / identity.vault);
// merchant payTo isolation is enforced strictly via VAULT_NON_PAYTO_DENYLIST.
const DENIED_OWNERS = [];

export function deriveBirth({ shared, agent, entropy, attestation = null }) {
  const problems = [];
  const req = { 'shared.verifier.commit': shared.verifier?.commit, 'shared.verifier.kit': shared.verifier?.kit,
    'shared.signingKeys.ed25519Hex': agent.keys?.ed25519Hex ?? shared.signingKeys?.ed25519Hex,
    'shared.signingKeys.mldsa87Sha256': agent.keys?.mldsa87Sha256 ?? shared.signingKeys?.mldsa87Sha256,
    'agent.name': agent.name, 'agent.description': agent.description, 'agent.image': agent.image, 'agent.owner': agent.owner,
    'agent.declaredBirthTime': agent.declaredBirthTime, 'agent.quantumNative': agent.quantumNative,
    'entropy (record, label)': entropy ? { record: entropy.record, label: entropy.label } : null };
  for (const p of findProblems(req, '$')) problems.push({ field: p.path.replace('$.', ''), problem: p.problem });
  if (typeof agent.owner === 'string' && DENIED_OWNERS.includes(agent.owner.toLowerCase())) problems.push({ field: 'agent.owner', problem: 'owner address is deny-listed' });
  if (problems.length) throw new RefusalError(problems);

  const record = entropy.record;
  const entropyRecordSha256 = sha256(utf8(jcs(record)));
  const form = attestation ? 'A+attest' : 'A';
  const ctx = { entropyRecordSha256, entropyLabel: entropy.label, attestationSha256: attestation ? sha256(utf8(jcs(attestation))) : undefined };
  const card = buildCard(shared, agent, entropy, form);
  const cardProblems = findProblems(card);
  const schemaErrors = validateCard(card);
  for (const p of cardProblems) problems.push({ field: 'card' + p.path.slice(1), problem: p.problem });
  for (const e of schemaErrors) problems.push({ field: 'card' + e.slice(1).split(':')[0], problem: e.split(': ').slice(1).join(': ') });
  if (problems.length) throw new RefusalError(problems);

  const { leaves, root, rootA } = buildLeaves(card, ctx);
  if (attestation) {
    if (attestation.rootA !== toHex(rootA) || attestation.cardHash !== toHex(keccak256(cardBytes(card)))) {
      throw new RefusalError([{ field: 'attestation', problem: 'does not sign this card and tree (rootA or cardHash differs)' }]);
    }
  }
  const entries = metadataEntries(card, root, ctx);
  const tokenURI = tokenUriFor(cardBytes(card));
  const calldata = encodeRegister(tokenURI, entries);
  return { card, cardJcs: jcs(card), leaves, root, rootA, entries, tokenURI, calldata, entropyRecordSha256, form };
}

/**
 * Recompute the birth root using ONLY the register calldata. Returns { ok, root, onChainRoot, card, leaves, problems }.
 */
export function rootFromCalldata(calldata) {
  const { tokenURI, entries } = decodeRegister(calldata);
  const problems = [];
  const text = cardFromTokenUri(tokenURI);
  const card = JSON.parse(text);
  if (jcs(card) !== text) problems.push('card in tokenURI is not RFC 8785 canonical');
  for (const e of validateCard(card)) problems.push('schema: ' + e);
  for (const p of findProblems(card)) problems.push('placeholder/empty at card' + p.path.slice(1) + ': ' + p.problem);
  const m = Object.fromEntries(entries.map((e) => [e.key, e.value]));
  for (const k of ['birthRoot', 'entropyRecordSha256', 'entropyLabel', 'birthRootForm']) if (!m[k]) problems.push('missing metadata ' + k);
  if (problems.length) return { ok: false, problems };
  const ctx = { entropyRecordSha256: m.entropyRecordSha256, entropyLabel: new TextDecoder().decode(m.entropyLabel), attestationSha256: m.birthAttestationSha256 };
  if (new TextDecoder().decode(m.birthRootForm) !== card.birth.form) problems.push('birthRootForm metadata disagrees with the card');
  if (card.birth.entropy.label !== ctx.entropyLabel) problems.push('entropyLabel metadata disagrees with the card');
  const { leaves, root, rootA } = buildLeaves(card, ctx);
  const onChainRoot = m.birthRoot;
  if (!eq(root, onChainRoot)) problems.push('recomputed root differs from the birthRoot metadata');
  return { ok: problems.length === 0, problems, root, rootA, onChainRoot, card, leaves, tokenURI, entries };
}

/** What the optional dual-signed attestation must sign for this agent: { rootA, cardHash } (hex). Same refusal rules as deriveBirth. */
export function attestationTarget({ shared, agent, entropy }) {
  const probe = deriveBirth({ shared, agent, entropy });
  const card = buildCard(shared, agent, entropy, 'A+attest');
  const ctx = { entropyRecordSha256: probe.entropyRecordSha256, entropyLabel: entropy.label, attestationSha256: new Uint8Array(32) };
  const { rootA } = buildLeaves(card, ctx);
  return { rootA: toHex(rootA), cardHash: toHex(keccak256(cardBytes(card))) };
}

