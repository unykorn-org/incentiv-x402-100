// Anchor plan for the UnyKorn Record Chain batch registry (operator writes it; nothing here sends a transaction).
// AnchorRegistry.anchor(bytes32 stream, bytes32 root, bytes32 prevRoot, uint64 count, uint64 firstRef, uint64 lastRef) is writer-only.
import { keccak256 } from './hash.js';
import { fromHex, toHex, utf8 } from './bytes.js';
import { buildTree, labelHash, leafHash, proofFor } from './merkle.js';

export const streamId = (name) => '0x' + toHex(keccak256(utf8(name)));

/** One anchor per birth root (count 1). prevRoot of seq n is the root of seq n-1; the operator reads it from the chain first. */
export function perRootPlan(registry, stream, entries) {
  let prev = '0x' + '00'.repeat(32);
  return entries.map((e, i) => { const args = { registry, stream: streamId(stream), root: e.birthRoot, prevRoot: prev, count: 1, firstRef: i + 1, lastRef: i + 1, agent: e.slug }; prev = e.birthRoot; return args; });
}

/** One anchor for a whole batch: the root of a tree over the birth roots, with an inclusion proof per agent. */
export function batchPlan(registry, stream, entries, firstRef = 1) {
  const label = (slug) => labelHash('g402.birth.v1.batch', slug);
  const leaves = entries.map((e) => leafHash(label(e.slug), fromHex(e.birthRoot)));
  const t = buildTree(leaves);
  return {
    anchor: { registry, stream: streamId(stream), root: '0x' + toHex(t.root), prevRootNote: 'read latestRoot(stream) from the registry, use it as prevRoot (zero for a new stream)', count: entries.length, firstRef, lastRef: firstRef + entries.length - 1 },
    proofs: entries.map((e, i) => ({ agent: e.slug, birthRoot: e.birthRoot, leaf: '0x' + toHex(leaves[i]), proof: proofFor(t, i).map((p) => '0x' + toHex(p)) })),
  };
}
