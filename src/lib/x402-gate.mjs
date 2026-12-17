import { decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, parseTransaction, recoverTransactionAddress, concatHex, pad, numberToHex } from 'viem';
import { INCENTIV_CHAIN, CANONICAL_TOKENS, CONTRACTS } from '../registry/mainnet.mjs';
import { ADDR_RE, HASH32_RE, sameAddr } from './math.mjs';

const TRANSFER_ABI = parseAbi(['function transfer(address to, uint256 amount)']);
const EXECUTE_BATCH_ABI = parseAbi(['function executeBatch(address[] dest, uint256[] value, bytes[] func)']);
const TRANSFER_SELECTOR = '0xa9059cbb';

export function markerAddress(validUntil) {
  const b = Buffer.alloc(20);
  b.write('x402', 0, 'ascii');
  b.writeBigUInt64BE(BigInt(validUntil), 4);
  return '0x' + b.toString('hex');
}

export function markerDeadline(address) {
  const b = Buffer.from(String(address || '').replace(/^0x/, ''), 'hex');
  if (b.length !== 20 || b.subarray(0, 4).toString('ascii') !== 'x402' || !b.subarray(12).every((x) => x === 0)) return null;
  return Number(b.readBigUInt64BE(4));
}

export function paymentNonceKey(paymentId, validUntil) {
  return BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint64' }], [paymentId, BigInt(validUntil)]))) >> 64n;
}

export function computeUserOpHash(op, entryPoint = CONTRACTS.entryPoint.address, chainId = INCENTIV_CHAIN.id) {
  const pair = (hi, lo) => concatHex([pad(numberToHex(hi), { size: 16 }), pad(numberToHex(lo), { size: 16 })]);
  const initCode = op.factory ? concatHex([op.factory, op.factoryData || '0x']) : '0x';
  const pmData = op.paymaster
    ? concatHex([
        op.paymaster,
        pad(numberToHex(op.paymasterVerificationGasLimit || 0n), { size: 16 }),
        pad(numberToHex(op.paymasterPostOpGasLimit || 0n), { size: 16 }),
        op.paymasterData || '0x'
      ])
    : '0x';
  const packed = keccak256(encodeAbiParameters(
    [
      { type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'bytes32' },
      { type: 'bytes32' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'bytes32' }
    ],
    [
      op.sender, op.nonce, keccak256(initCode), keccak256(op.callData),
      pair(op.verificationGasLimit, op.callGasLimit), op.preVerificationGas,
      pair(op.maxPriorityFeePerGas, op.maxFeePerGas), keccak256(pmData)
    ]
  ));
  return keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
    [packed, entryPoint, BigInt(chainId)]
  )).toLowerCase();
}

export function decodeUserOpCalldata(callData) {
  const d = decodeFunctionData({ abi: EXECUTE_BATCH_ABI, data: callData });
  if (d.functionName !== 'executeBatch') throw new Error('callData is not executeBatch');
  const [dest, value, func] = d.args;
  if (dest.length !== value.length || dest.length !== func.length) throw new Error('array length mismatch');
  return dest.map((to, i) => {
    let decoded = null;
    try {
      const inner = decodeFunctionData({ abi: TRANSFER_ABI, data: func[i] });
      decoded = { fn: inner.functionName, to: inner.args[0], amount: inner.args[1].toString() };
    } catch { /* non-transfer inner call */ }
    return { to, value: value[i].toString(), data: func[i], decoded };
  });
}

export function buildAcceptsForEndpoint(endpoint, cfg) {
  const base = {
    network: INCENTIV_CHAIN.network,
    asset: CANONICAL_TOKENS.USDC.address,
    amount: endpoint.priceAtomic,
    payTo: cfg.payTo,
    maxTimeoutSeconds: 120
  };
  const list = [{ ...base, scheme: 'incentiv-eoa-tx', extra: {} }];
  if (cfg.useropEnabled) {
    list.push({ ...base, scheme: 'incentiv-userop', extra: { entryPoint: CONTRACTS.entryPoint.address } });
  }
  return list;
}

export async function verifyPaymentPayloadLocally(payment, req, nowS = Math.floor(Date.now() / 1000)) {
  if (!payment || typeof payment !== 'object') return { ok: false, reason: 'invalid_payload' };
  if (Number(payment.x402Version) !== 2) return { ok: false, reason: 'invalid_x402_version' };
  const a = payment.accepted;
  if (!a || typeof a !== 'object') return { ok: false, reason: 'invalid_payment_requirements' };
  if (a.network !== INCENTIV_CHAIN.network) return { ok: false, reason: 'invalid_network' };
  if (a.scheme !== req.scheme) return { ok: false, reason: 'invalid_scheme' };
  if (!sameAddr(a.asset, req.asset)) return { ok: false, reason: 'asset_mismatch' };
  if (!sameAddr(a.payTo, req.payTo)) return { ok: false, reason: 'payto_mismatch' };
  if (String(a.amount) !== String(req.amount)) return { ok: false, reason: 'amount_mismatch' };
  const p = payment.payload;
  if (!p || typeof p !== 'object') return { ok: false, reason: 'invalid_payload' };

  if (req.scheme === 'incentiv-eoa-tx') {
    if (typeof p.signedTransaction !== 'string' || !/^0x02[0-9a-fA-F]+$/.test(p.signedTransaction)) {
      return { ok: false, reason: 'invalid_payload' };
    }
    try {
      const tx = parseTransaction(p.signedTransaction);
      if (tx.type !== 'eip1559' || tx.chainId !== INCENTIV_CHAIN.id) return { ok: false, reason: 'invalid_network' };
      if (!sameAddr(tx.to, req.asset)) return { ok: false, reason: 'asset_mismatch' };
      if (tx.value !== undefined && tx.value !== 0n) return { ok: false, reason: 'invalid_payload' };
      if (typeof tx.gas === 'bigint' && tx.gas > 120000n) return { ok: false, reason: 'invalid_payload' };
      const data = String(tx.data || '').toLowerCase();
      if (!data.startsWith(TRANSFER_SELECTOR) || data.length !== 138) return { ok: false, reason: 'invalid_payload' };
      const toWord = '0x' + data.slice(34, 74);
      const amtWord = BigInt('0x' + data.slice(74));
      if (!sameAddr(toWord, req.payTo)) return { ok: false, reason: 'payto_mismatch' };
      if (amtWord !== BigInt(req.amount)) return { ok: false, reason: 'amount_mismatch' };
      const al = tx.accessList;
      if (!Array.isArray(al) || al.length !== 1 || (al[0].storageKeys || []).length !== 0) return { ok: false, reason: 'invalid_payload' };
      const vu = markerDeadline(al[0].address);
      if (vu === null) return { ok: false, reason: 'invalid_payload' };
      if (vu <= nowS) return { ok: false, reason: 'payment_expired' };
      if (vu > nowS + 305) return { ok: false, reason: 'invalid_payment_requirements' };
      const payer = (await recoverTransactionAddress({ serializedTransaction: p.signedTransaction })).toLowerCase();
      return { ok: true, payer, validUntil: vu };
    } catch {
      return { ok: false, reason: 'invalid_payload' };
    }
  }

  if (req.scheme === 'incentiv-userop') {
    const vu = Number(p.validUntil);
    if (!Number.isInteger(vu) || vu <= nowS || vu > nowS + 305) return { ok: false, reason: vu <= nowS ? 'payment_expired' : 'invalid_payload' };
    if (!HASH32_RE.test(String(p.paymentId || '')) || !HASH32_RE.test(String(p.userOpHash || ''))) return { ok: false, reason: 'invalid_payload' };
    const w = p.userOperation;
    if (!w || !ADDR_RE.test(String(w.sender || ''))) return { ok: false, reason: 'invalid_payload' };
    if (typeof w.signature !== 'string' || !/^0x[0-9a-fA-F]{4,}$/.test(w.signature)) {
      return { ok: false, reason: 'missing_userop_signature' };
    }
    try {
      const op = {
        sender: w.sender,
        nonce: BigInt(w.nonce),
        callData: w.callData,
        callGasLimit: BigInt(w.callGasLimit),
        verificationGasLimit: BigInt(w.verificationGasLimit),
        preVerificationGas: BigInt(w.preVerificationGas),
        maxFeePerGas: BigInt(w.maxFeePerGas),
        maxPriorityFeePerGas: BigInt(w.maxPriorityFeePerGas),
        signature: w.signature,
        ...(w.factory ? { factory: w.factory, factoryData: w.factoryData || '0x' } : {}),
        ...(w.paymaster ? {
          paymaster: w.paymaster,
          paymasterVerificationGasLimit: BigInt(w.paymasterVerificationGasLimit),
          paymasterPostOpGasLimit: BigInt(w.paymasterPostOpGasLimit),
          paymasterData: w.paymasterData || '0x'
        } : {})
      };
      const recomputed = computeUserOpHash(op);
      if (recomputed !== String(p.userOpHash).toLowerCase()) return { ok: false, reason: 'userop_hash_mismatch' };
      if ((op.nonce >> 64n) !== paymentNonceKey(p.paymentId, vu)) return { ok: false, reason: 'userop_nonce_mismatch' };
      const calls = decodeUserOpCalldata(op.callData);
      const payCall = op.paymaster ? calls[1] : calls[0];
      if (op.paymaster && (!sameAddr(op.paymaster, CONTRACTS.unifiedTokenPaymaster.address) || calls.length !== 2)) {
        return { ok: false, reason: 'userop_paymaster_mismatch' };
      }
      if (!op.paymaster && calls.length !== 1) return { ok: false, reason: 'invalid_payload' };
      if (!payCall || !payCall.decoded || !sameAddr(payCall.to, req.asset)) return { ok: false, reason: 'asset_mismatch' };
      if (!sameAddr(payCall.decoded.to, req.payTo)) return { ok: false, reason: 'payto_mismatch' };
      if (BigInt(payCall.decoded.amount) !== BigInt(req.amount)) return { ok: false, reason: 'amount_mismatch' };
      return { ok: true, payer: op.sender.toLowerCase(), validUntil: vu, userOpHash: recomputed };
    } catch {
      return { ok: false, reason: 'invalid_payload' };
    }
  }

  return { ok: false, reason: 'unsupported_scheme' };
}

async function postFacilitator(ep, payment, requirements) {
  const body = JSON.stringify({ x402Version: 2, paymentPayload: payment, paymentRequirements: requirements });
  const r = await fetch(`${INCENTIV_CHAIN.facilitatorUrl}${ep}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(62000)
  });
  const j = await r.json().catch(() => null);
  let extensionResponses = null;
  const extHdr = r.headers.get('extension-responses');
  if (extHdr) {
    try {
      extensionResponses = JSON.parse(Buffer.from(extHdr, 'base64').toString('utf8'));
    } catch { /* ignore malformed facilitator extension header */ }
  }
  return { status: r.status, json: j, extensionResponses, extensionResponsesRaw: extHdr || null };
}

export async function verifyViaFacilitator(payment, requirements) {
  try {
    const v = await postFacilitator('/verify', payment, requirements);
    if (v.status !== 200 || !v.json || v.json.isValid !== true) {
      return { ok: false, status: 402, charged: false, detail: v.json || { status: v.status } };
    }
    return {
      ok: true,
      payer: v.json.payer || null,
      detail: v.json,
      extensionResponses: v.extensionResponses,
      extensionResponsesRaw: v.extensionResponsesRaw
    };
  } catch (e) {
    return {
      ok: false,
      status: 402,
      charged: false,
      detail: { error: 'facilitator_verify_error', message: String(e?.message || e) }
    };
  }
}

export async function settleViaFacilitator(payment, requirements) {
  try {
    const s = await postFacilitator('/settle', payment, requirements);
    if (s.status !== 200 || !s.json || s.json.success !== true || !s.json.transaction) {
      return { ok: false, status: 503, charged: 'unknown', detail: s.json || { status: s.status } };
    }
    return {
      ok: true,
      receipt: s.json,
      extensionResponses: s.extensionResponses,
      extensionResponsesRaw: s.extensionResponsesRaw
    };
  } catch (e) {
    return {
      ok: false,
      status: 503,
      charged: 'unknown',
      detail: { error: 'facilitator_settle_error', message: String(e?.message || e) }
    };
  }
}
