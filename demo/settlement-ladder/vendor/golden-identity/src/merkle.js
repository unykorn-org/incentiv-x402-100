// Sorted-pair Merkle tree that is byte-compatible with @openzeppelin/merkle-tree StandardMerkleTree
// (and therefore with OpenZeppelin MerkleProof on-chain). Leaf = keccak256(keccak256(abi.encode(bytes32,bytes32))).
import { keccak256 } from './hash.js';
import { concat, eq, toHex, utf8 } from './bytes.js';

const cmp = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; };

export const labelHash = (domain, name) => keccak256(utf8(domain + ':' + name));
export const leafHash = (label32, value32) => keccak256(keccak256(concat(label32, value32)));
export const hashPair = (a, b) => keccak256(cmp(a, b) <= 0 ? concat(a, b) : concat(b, a));

/** leaves: array of 32-byte leaf hashes. Returns { root, tree, order } where order maps input index -> tree index. */
export function buildTree(leaves) {
  if (leaves.length === 0) throw new Error('merkle: no leaves');
  const idx = leaves.map((h, i) => ({ h, i })).sort((x, y) => cmp(x.h, y.h));
  const n = idx.length;
  const tree = new Array(2 * n - 1);
  const order = new Array(n);
  idx.forEach((e, k) => { tree[tree.length - 1 - k] = e.h; order[e.i] = tree.length - 1 - k; });
  for (let i = tree.length - 1 - n; i >= 0; i--) tree[i] = hashPair(tree[2 * i + 1], tree[2 * i + 2]);
  return { root: tree[0], tree, order };
}

export function proofFor(t, inputIndex) {
  let i = t.order[inputIndex];
  const proof = [];
  while (i > 0) { proof.push(t.tree[i % 2 === 1 ? i + 1 : i - 1]); i = Math.floor((i - 1) / 2); }
  return proof;
}

export function verifyProof(proof, root, leaf) {
  let h = leaf;
  for (const p of proof) h = hashPair(h, p);
  return eq(h, root);
}
export const hex = (u) => '0x' + toHex(u);
