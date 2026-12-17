import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 as _sha256, sha512 as _sha512 } from '@noble/hashes/sha2.js';
export const keccak256 = (b) => keccak_256(b);
export const sha256 = (b) => _sha256(b);
export const sha512 = (b) => _sha512(b);
