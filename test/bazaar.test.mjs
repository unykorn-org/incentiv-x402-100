import test from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { encodeFunctionData, keccak256, parseAbi, verifyTypedData } from 'viem';
import { ENDPOINTS, BY_PATH } from '../src/catalog.mjs';
import { createServer } from '../src/server.mjs';
import { CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';
import { markerAddress } from '../src/lib/x402-gate.mjs';
import {
  BAZAAR_LIMITS,
  MERCHANT_LISTING_EXTENSION,
  buildBazaarExtension,
  buildListingTypedData,
  canonicalJson,
  checkBazaarSchema,
  pickCatalogRequirements,
  sanitizeSchemaForBazaar,
  signMerchantListingProof
} from '../src/lib/bazaar.mjs';

test('canonicalJson sorts keys recursively, omits undefined, and preserves address casing when normalizeAddresses=false', () => {
  const checksumAddr = '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9';
  const obj = { z: 1, nested: { b: checksumAddr, a: undefined, c: [2, 1] }, a: 'first' };
  const s = canonicalJson(obj, false);
  assert.equal(s, `{"a":"first","nested":{"b":"${checksumAddr}","c":[2,1]},"z":1}`);
  const norm = canonicalJson(obj, true);
  assert.equal(norm, `{"a":"first","nested":{"b":"${checksumAddr.toLowerCase()}","c":[2,1]},"z":1}`);
});

test('checkBazaarSchema & sanitizeSchemaForBazaar reject and strip regex/ref keywords', () => {
  const dirty = {
    type: 'object',
    properties: {
      ref: { type: 'string', pattern: '^[a-z]+$' },
      ext: { $ref: 'https://example.com/schema.json' }
    },
    patternProperties: { '^x-': { type: 'string' } }
  };
  assert.equal(checkBazaarSchema(dirty), 'regex');
  assert.equal(checkBazaarSchema({ $ref: '#/defs/x' }), 'ref');
  const cleaned = sanitizeSchemaForBazaar(dirty);
  assert.equal(checkBazaarSchema(cleaned), 'ok');
  assert.equal(cleaned.properties.ref.pattern, undefined);
  assert.equal(cleaned.properties.ext.$ref, undefined);
  assert.equal(cleaned.patternProperties, undefined);
});

test('buildBazaarExtension generates valid <= 4096 char extensions across all 100 endpoints', () => {
  assert.equal(ENDPOINTS.length, 100);
  for (const ep of ENDPOINTS) {
    const ext = buildBazaarExtension(ep);
    assert.equal(ext.info.input.type, 'http');
    assert.equal(ext.info.input.method, ep.method);
    assert.equal(ext.info.input.bodyType, 'json');
    assert.ok(JSON.stringify(ext).length <= BAZAAR_LIMITS.maxExtensionChars, `${ep.id} exceeded extension limit`);
    assert.equal(checkBazaarSchema(ext.schema), 'ok', `${ep.id} failed schema safety check`);
  }
});

test('EIP-712 Listing typed data & signMerchantListingProof round-trip for EOA and UserOp requirements', async () => {
  const merchant = privateKeyToAccount(generatePrivateKey());
  const ep = BY_PATH.get('/incentiv/aa/derive-smart-account');
  const bazaar = buildBazaarExtension(ep);
  const expiresAt = Math.floor(Date.now() / 1000) + 240;

  // EOA: pickCatalogRequirements drops empty extra
  const eoaReq = {
    scheme: 'incentiv-eoa-tx',
    network: INCENTIV_CHAIN.network,
    asset: CANONICAL_TOKENS.USDC.address,
    amount: ep.priceAtomic,
    payTo: merchant.address,
    maxTimeoutSeconds: 120,
    extra: {}
  };
  assert.equal('extra' in pickCatalogRequirements(eoaReq), false);

  const eoaProof = await signMerchantListingProof({
    resource: `https://incentiv.genesis402.com${ep.path}`,
    method: 'POST',
    description: ep.description,
    serviceName: 'Incentiv x402 Suite',
    tags: ep.tags,
    requirement: eoaReq,
    bazaar,
    expiresAt
  }, (td) => merchant.signTypedData(td));

  assert.equal(eoaProof.extension.info.expiresAt, expiresAt);
  assert.ok(eoaProof.extension.info.signatures[eoaProof.digest]);
  const validEoa = await verifyTypedData({
    ...eoaProof.typedData,
    address: merchant.address,
    signature: eoaProof.signature
  });
  assert.equal(validEoa, true);

  // UserOp: pickCatalogRequirements retains entryPoint
  const uopReq = {
    scheme: 'incentiv-userop',
    network: INCENTIV_CHAIN.network,
    asset: CANONICAL_TOKENS.USDC.address,
    amount: ep.priceAtomic,
    payTo: merchant.address,
    maxTimeoutSeconds: 120,
    extra: { entryPoint: CONTRACTS.entryPoint.address, ignored: 'strip-me' }
  };
  const pickedUop = pickCatalogRequirements(uopReq);
  assert.deepEqual(pickedUop.extra, { entryPoint: CONTRACTS.entryPoint.address });

  const uopBuilt = buildListingTypedData({
    resource: `https://incentiv.genesis402.com${ep.path}`,
    method: 'POST',
    description: ep.description,
    serviceName: 'Incentiv x402 Suite',
    tags: ep.tags,
    requirement: uopReq,
    bazaar,
    expiresAt
  });
  assert.notEqual(uopBuilt.detailsHash, eoaProof.detailsHash);
});

test('server 402 includes extensions.bazaar and 200 surfaces EXTENSION-RESPONSES & X-Incentiv-Bazaar-Status', async () => {
  const merchant = privateKeyToAccount(generatePrivateKey());
  const buyer = privateKeyToAccount(generatePrivateKey());
  const extRespB64 = Buffer.from(JSON.stringify({ bazaar: { status: 'success' } })).toString('base64');

  const srv = createServer({
    payTo: merchant.address,
    useropEnabled: true,
    freePreview: false,
    publicOrigin: 'https://incentiv.genesis402.com',
    settleFn: async (payment, req) => {
      assert.ok(payment.extensions?.bazaar);
      assert.ok(payment.extensions?.[MERCHANT_LISTING_EXTENSION]?.info?.signatures);
      return {
        ok: true,
        receipt: {
          success: true,
          transaction: keccak256(payment.payload.signedTransaction),
          network: INCENTIV_CHAIN.network,
          payer: buyer.address,
          amount: req.amount
        },
        extensionResponses: { bazaar: { status: 'success' } },
        extensionResponsesRaw: extRespB64
      };
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const path = '/incentiv/staking/build-wrap-wcent';
    const cRes = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(cRes.status, 402);
    const challenge = await cRes.json();
    assert.equal(challenge.resource.serviceName, 'Incentiv x402 Suite');
    assert.ok(Array.isArray(challenge.resource.tags) && challenge.resource.tags.length <= 5);
    assert.ok(challenge.extensions?.bazaar?.info?.input?.type === 'http');
    assert.equal(checkBazaarSchema(challenge.extensions.bazaar.schema), 'ok');

    const req = challenge.accepts[0];
    const validUntil = Math.floor(Date.now() / 1000) + 90;
    const rawTx = await buyer.signTransaction({
      type: 'eip1559',
      chainId: INCENTIV_CHAIN.id,
      to: CANONICAL_TOKENS.USDC.address,
      value: 0n,
      nonce: 0,
      gas: 100000n,
      maxFeePerGas: 10_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), functionName: 'transfer', args: [merchant.address, BigInt(req.amount)] }),
      accessList: [{ address: markerAddress(validUntil), storageKeys: [] }]
    });

    const proof = await signMerchantListingProof({
      resource: challenge.resource.url,
      method: 'POST',
      description: challenge.resource.description,
      mimeType: challenge.resource.mimeType,
      serviceName: challenge.resource.serviceName,
      tags: challenge.resource.tags,
      requirement: req,
      bazaar: challenge.extensions.bazaar,
      expiresAt: Math.floor(Date.now() / 1000) + 240
    }, (td) => merchant.signTypedData(td));

    const sigHdr = Buffer.from(JSON.stringify({
      x402Version: 2,
      resource: challenge.resource,
      accepted: req,
      payload: { signedTransaction: rawTx },
      extensions: {
        bazaar: challenge.extensions.bazaar,
        [MERCHANT_LISTING_EXTENSION]: proof.extension
      }
    })).toString('base64');

    const okRes = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': sigHdr },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('x-incentiv-bazaar-status'), 'success');
    assert.equal(okRes.headers.get('extension-responses'), extRespB64);
    const body = await okRes.json();
    assert.deepEqual(body.bazaar_status, { status: 'success' });
    assert.equal(body.erc8004_feedback_hint?.agent_id, 95721);
    assert.equal(body.erc8004_feedback_hint?.scan_url, 'https://8004scan.io/agents/base/95721');
    const prDecoded = JSON.parse(Buffer.from(okRes.headers.get('payment-response'), 'base64').toString('utf8'));
    assert.equal(prDecoded.erc8004_feedback_hint?.agent_id, 95721);
  } finally {
    srv.close();
  }
});
