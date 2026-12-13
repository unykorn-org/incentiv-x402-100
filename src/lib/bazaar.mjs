import { getAddress, hashTypedData, keccak256, stringToHex } from 'viem';
import { INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { ADDR_RE } from './math.mjs';

export const MERCHANT_LISTING_EXTENSION = 'incentiv-listing';
export const LISTING_PROOF_TTL_SECONDS = 300;
export const BAZAAR_LIMITS = Object.freeze({
  maxEntriesPerPayTo: 50,
  maxEntriesPerDomain: 50,
  maxExtensionChars: 4_096,
  maxEntryChars: 8_192,
  maxUrlChars: 2_048,
  maxDescriptionChars: 500,
  maxServiceNameChars: 32,
  maxTagChars: 32,
  maxTags: 5,
  maxSchemaDepth: 32
});

export const LISTING_TYPES = Object.freeze({
  Listing: [
    { name: 'resource', type: 'string' },
    { name: 'method', type: 'string' },
    { name: 'payTo', type: 'address' },
    { name: 'detailsHash', type: 'bytes32' },
    { name: 'expiresAt', type: 'uint64' }
  ]
});

const REFERENCE_KEYWORDS = new Set([
  '$ref', '$dynamicRef', '$recursiveRef', '$id', '$anchor', '$dynamicAnchor', '$recursiveAnchor'
]);
const ONE_SCHEMA_KEYS = ['additionalItems', 'additionalProperties', 'propertyNames', 'contains', 'not', 'if', 'then', 'else', 'unevaluatedItems', 'unevaluatedProperties', 'contentSchema', 'items'];
const SCHEMA_LIST_KEYS = ['allOf', 'anyOf', 'oneOf', 'prefixItems', 'items'];
const SCHEMA_MAP_KEYS = ['properties', 'definitions', '$defs', 'dependentSchemas', 'dependencies'];

/**
 * Deterministic JSON serialization matching @incentiv/x402 catalog.ts `canonical()`.
 * Sorts object keys recursively; preserves array ordering; omits undefined object properties.
 */
export function canonicalJson(value, normalizeAddresses = false) {
  const walk = (v) => {
    if (typeof v === 'string') {
      return normalizeAddresses && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : v;
    }
    if (Array.isArray(v)) return v.map((item) => (item === undefined ? null : walk(item)));
    if (v && typeof v === 'object') {
      const out = Object.create(null);
      for (const k of Object.keys(v).sort()) {
        if (v[k] !== undefined) out[k] = walk(v[k]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(walk(value)) ?? '';
}

/**
 * Checks a JSON Schema for Incentiv Bazaar catalog safety:
 * rejects regex patterns, schema references ($ref/$id), and nesting deeper than 32.
 */
export function checkBazaarSchema(schema, depth = 0) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return 'ok';
  if (depth > BAZAAR_LIMITS.maxSchemaDepth) return 'too deep';
  if (typeof schema.pattern === 'string' || schema.patternProperties !== undefined) return 'regex';
  for (const k of REFERENCE_KEYWORDS) {
    if (schema[k] !== undefined) return 'ref';
  }
  const subschemas = [];
  for (const k of ONE_SCHEMA_KEYS) {
    if (schema[k] && typeof schema[k] === 'object' && !Array.isArray(schema[k])) subschemas.push(schema[k]);
  }
  for (const k of SCHEMA_LIST_KEYS) {
    if (Array.isArray(schema[k])) subschemas.push(...schema[k]);
  }
  for (const k of SCHEMA_MAP_KEYS) {
    if (schema[k] && typeof schema[k] === 'object' && !Array.isArray(schema[k])) {
      subschemas.push(...Object.values(schema[k]));
    }
  }
  for (const sub of subschemas) {
    const r = checkBazaarSchema(sub, depth + 1);
    if (r !== 'ok') return r;
  }
  return 'ok';
}

/**
 * Strips regex/reference keywords from an arbitrary JSON Schema so imported schemas pass Bazaar checks.
 */
export function sanitizeSchemaForBazaar(schema, depth = 0) {
  if (!schema || typeof schema !== 'object') return schema;
  if (depth >= BAZAAR_LIMITS.maxSchemaDepth - 4) return { type: 'object' };
  if (Array.isArray(schema)) return schema.map((s) => sanitizeSchemaForBazaar(s, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'pattern' || k === 'patternProperties' || REFERENCE_KEYWORDS.has(k)) continue;
    if (v && typeof v === 'object') {
      out[k] = sanitizeSchemaForBazaar(v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function sanitizeBazaarDescription(desc) {
  if (typeof desc !== 'string') return undefined;
  const cleaned = desc.replace(/[\t\n\r\u2028\u2029]+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length <= BAZAAR_LIMITS.maxDescriptionChars
    ? cleaned
    : cleaned.slice(0, BAZAAR_LIMITS.maxDescriptionChars - 3) + '...';
}

export function sanitizeBazaarTags(tags) {
  if (!Array.isArray(tags)) return undefined;
  const out = [];
  const seen = new Set();
  for (const entry of tags) {
    if (typeof entry !== 'string') continue;
    const t = entry.trim();
    if (!t || t.length > BAZAAR_LIMITS.maxTagChars) continue;
    if (!/^[\x20-\x7e]+$/.test(t)) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= BAZAAR_LIMITS.maxTags) break;
  }
  return out.length ? out : undefined;
}

export function sanitizeServiceName(name) {
  if (typeof name !== 'string') return undefined;
  const s = name.trim();
  if (!s || s.length > BAZAAR_LIMITS.maxServiceNameChars) return undefined;
  if (!/^[\x20-\x7e]+$/.test(s)) return undefined;
  return s;
}

/**
 * Matches @incentiv/x402 catalog.ts `pickRequirements()`.
 */
export function pickCatalogRequirements(r) {
  const kept = {};
  const entryPoint = r?.extra?.entryPoint;
  if (r.scheme === 'incentiv-userop' && typeof entryPoint === 'string' && ADDR_RE.test(entryPoint)) {
    kept.entryPoint = entryPoint;
  }
  if (r?.extra?.paymentFlow === 'upfront') kept.paymentFlow = 'upfront';
  const listed = {
    scheme: r.scheme,
    network: r.network,
    asset: r.asset,
    amount: String(r.amount),
    payTo: r.payTo,
    maxTimeoutSeconds: r.maxTimeoutSeconds
  };
  return Object.keys(kept).length ? { ...listed, extra: kept } : listed;
}

/**
 * Builds an x402 Bazaar discovery extension for an HTTP POST or GET endpoint,
 * verified against checkBazaarSchema() and maxExtensionChars (4,096 chars).
 */
export function buildBazaarExtension(endpoint) {
  const method = String(endpoint.method || 'POST').toUpperCase();
  const bodySchema = sanitizeSchemaForBazaar(endpoint.inputSchema || { type: 'object', properties: {} });
  const exampleOutput = endpoint.exampleOutput || {
    ok: true,
    endpoint: endpoint.id || 'x402-service',
    network: INCENTIV_CHAIN.network
  };

  let ext;
  if (method === 'GET' || method === 'HEAD' || method === 'DELETE') {
    ext = {
      info: {
        input: {
          type: 'http',
          method,
          ...(endpoint.exampleInput && Object.keys(endpoint.exampleInput).length ? { queryParams: endpoint.exampleInput } : {})
        },
        output: {
          type: 'json',
          example: exampleOutput
        }
      },
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          input: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', enum: ['GET', 'HEAD', 'DELETE'] },
              queryParams: bodySchema
            },
            required: ['type', 'method'],
            additionalProperties: false
          },
          output: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              example: { type: 'object' }
            },
            required: ['type']
          }
        },
        required: ['input']
      }
    };
  } else {
    ext = {
      info: {
        input: {
          type: 'http',
          method,
          bodyType: 'json',
          body: endpoint.exampleInput || {}
        },
        output: {
          type: 'json',
          example: exampleOutput
        }
      },
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          input: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', enum: ['POST', 'PUT', 'PATCH'] },
              bodyType: { type: 'string', enum: ['json', 'form-data', 'text'] },
              body: bodySchema
            },
            required: ['type', 'method', 'bodyType', 'body'],
            additionalProperties: false
          },
          output: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              example: { type: 'object' }
            },
            required: ['type']
          }
        },
        required: ['input']
      }
    };
  }

  // Fallback compact schema if full inputSchema + examples exceed 4,096 chars
  if (JSON.stringify(ext).length > BAZAAR_LIMITS.maxExtensionChars) {
    if (ext.schema?.properties?.input?.properties?.body) {
      ext.schema.properties.input.properties.body = { type: 'object' };
    }
    if (JSON.stringify(ext).length > BAZAAR_LIMITS.maxExtensionChars && ext.info?.output) {
      ext.info.output = { type: 'json', example: { ok: true } };
    }
  }
  const len = JSON.stringify(ext).length;
  if (len > BAZAAR_LIMITS.maxExtensionChars) {
    throw new Error(`bazaar extension (${len} chars) exceeds ${BAZAAR_LIMITS.maxExtensionChars}`);
  }
  const schemaStatus = checkBazaarSchema(ext.schema);
  if (schemaStatus !== 'ok') {
    throw new Error(`bazaar schema failed safety check: ${schemaStatus}`);
  }
  return ext;
}

/**
 * Constructs the normalized DiscoveryEntry object (without `lastUpdated`) and computes
 * the exact EIP-712 `Listing` typed data expected by Incentiv's facilitator catalog.
 */
export function buildListingTypedData({
  resource,
  method = 'POST',
  description,
  mimeType = 'application/json',
  serviceName,
  tags,
  iconUrl,
  requirement,
  bazaar,
  dynamicPricing = false,
  expiresAt
}) {
  const picked = pickCatalogRequirements(requirement);
  const checksumPayTo = getAddress(String(picked.payTo).toLowerCase());
  const reqForHash = {
    ...picked,
    payTo: checksumPayTo.toLowerCase(),
    asset: String(picked.asset).toLowerCase()
  };
  const cleanDescription = sanitizeBazaarDescription(description);
  const cleanServiceName = sanitizeServiceName(serviceName);
  const cleanTags = sanitizeBazaarTags(tags);
  const extensions = {
    bazaar,
    ...(dynamicPricing ? { [MERCHANT_LISTING_EXTENSION]: { info: { pricing: 'dynamic' } } } : {})
  };
  const details = {
    resource,
    type: 'http',
    x402Version: 2,
    ...(cleanDescription ? { description: cleanDescription } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(cleanServiceName ? { serviceName: cleanServiceName } : {}),
    ...(cleanTags ? { tags: cleanTags } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    extensions
  };
  const entryForSize = { ...details, accepts: [picked], lastUpdated: '2026-01-01T00:00:00.000Z' };
  const totalChars = JSON.stringify(entryForSize).length;
  if (totalChars > BAZAAR_LIMITS.maxEntryChars) {
    throw new Error(`normalized listing (${totalChars} chars) exceeds ${BAZAAR_LIMITS.maxEntryChars}`);
  }
  const detailsJson = canonicalJson({ ...details, accepts: [reqForHash] }, false);
  const detailsHash = keccak256(stringToHex(detailsJson));

  const typedData = {
    domain: {
      name: 'Incentiv Bazaar Listing',
      version: '1',
      chainId: INCENTIV_CHAIN.id
    },
    types: LISTING_TYPES,
    primaryType: 'Listing',
    message: {
      resource,
      method: String(method).toUpperCase(),
      payTo: checksumPayTo,
      detailsHash,
      expiresAt: BigInt(expiresAt)
    }
  };
  const digest = hashTypedData(typedData);
  return { typedData, digest, detailsHash, normalizedEntry: details, requirement: picked };
}

/**
 * Signs an EIP-712 Incentiv Bazaar listing proof using the merchant (`payTo`) signer
 * and returns the `incentiv-listing` extension object to embed in `paymentPayload.extensions`.
 */
export async function signMerchantListingProof(params, signTypedData) {
  const { typedData, digest, detailsHash } = buildListingTypedData(params);
  const signature = await signTypedData(typedData);
  const info = {
    ...(params.dynamicPricing ? { pricing: 'dynamic' } : {}),
    expiresAt: Number(params.expiresAt),
    signatures: { [digest]: signature }
  };
  return {
    digest,
    detailsHash,
    signature,
    typedData,
    extension: { info }
  };
}
