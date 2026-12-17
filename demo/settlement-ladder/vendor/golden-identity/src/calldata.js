import { encodeFunctionData, decodeFunctionData, parseAbi, parseAbiItem } from 'viem';
import { base64ToBytes, bytesToBase64, fromHex, utf8 } from './bytes.js';

export const REGISTRY_ABI = parseAbi([
  'function register(string agentURI, (string metadataKey, bytes metadataValue)[] metadata) returns (uint256 agentId)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getMetadata(uint256 agentId, string metadataKey) view returns (bytes)',
]);
export const REGISTERED_EVENT = parseAbiItem('event Registered(uint256 indexed agentId, string agentURI, address indexed owner)');
export const METADATA_SET_EVENT = parseAbiItem('event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue)');

const DATA_PREFIX = 'data:application/json;base64,';
export const tokenUriFor = (cardUtf8Bytes) => DATA_PREFIX + bytesToBase64(cardUtf8Bytes);
export function cardFromTokenUri(uri) {
  if (!uri.startsWith(DATA_PREFIX)) throw new Error('tokenURI is not a base64 JSON data URI');
  return new TextDecoder('utf-8', { fatal: true }).decode(base64ToBytes(uri.slice(DATA_PREFIX.length)));
}

/** entries: [{ key, value: Uint8Array }] -> exact register(string, MetadataEntry[]) calldata (0x-hex). */
export function encodeRegister(tokenURI, entries) {
  return encodeFunctionData({
    abi: REGISTRY_ABI,
    functionName: 'register',
    args: [tokenURI, entries.map((e) => ({ metadataKey: e.key, metadataValue: '0x' + Array.from(e.value, (b) => b.toString(16).padStart(2, '0')).join('') }))],
  });
}

/** calldata hex -> { tokenURI, entries: [{ key, value: Uint8Array }] } */
export function decodeRegister(calldata) {
  const d = decodeFunctionData({ abi: REGISTRY_ABI, data: calldata });
  if (d.functionName !== 'register' || d.args.length !== 2) throw new Error('calldata is not register(string, MetadataEntry[])');
  return { tokenURI: d.args[0], entries: d.args[1].map((e) => ({ key: e.metadataKey, value: fromHex(e.metadataValue) })) };
}
export { utf8 };
