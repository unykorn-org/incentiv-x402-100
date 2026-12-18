import { encodeFunctionData, numberToHex, parseAbi } from 'viem';
import { CANONICAL_TOKENS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { computeUserOpHash, paymentNonceKey } from './x402-gate.mjs';

// A sample incentiv-userop payment for the offline checker. It is well formed and bound to its price, recipient and
// deadline, but it cannot pay anyone: the deadline is in the past, the account is a made-up address and the signature
// is zeros. asOf is the time to check it against, because any payment is only valid for a few minutes.
const asOf = 1797552000; // 2026-12-18T00:00:00Z
const validUntil = asOf + 120;
const paymentId = '0x' + '04'.repeat(32);
const requirements = {
  scheme: 'incentiv-userop',
  network: INCENTIV_CHAIN.network,
  asset: CANONICAL_TOKENS.USDC.address,
  amount: '2000',
  payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9'
};
const transfer = encodeFunctionData({
  abi: parseAbi(['function transfer(address to, uint256 amount)']),
  args: [requirements.payTo, BigInt(requirements.amount)]
});
const op = {
  sender: '0x0000000000000000000000000000000000000402',
  nonce: paymentNonceKey(paymentId, validUntil) << 64n,
  callData: encodeFunctionData({
    abi: parseAbi(['function executeBatch(address[] dest, uint256[] value, bytes[] func)']),
    args: [[requirements.asset], [0n], [transfer]]
  }),
  callGasLimit: 200000n,
  verificationGasLimit: 100000n,
  preVerificationGas: 60000n,
  maxFeePerGas: 1000000000n,
  maxPriorityFeePerGas: 1000000000n
};

export const SAMPLE_USEROP_CHECK = {
  paymentPayload: {
    x402Version: 2,
    accepted: requirements,
    payload: {
      paymentId,
      validUntil,
      userOpHash: computeUserOpHash(op),
      userOperation: {
        ...Object.fromEntries(Object.entries(op).map(([k, v]) => [k, typeof v === 'bigint' ? numberToHex(v) : v])),
        signature: '0x' + '00'.repeat(65)
      }
    }
  },
  paymentRequirements: requirements,
  asOf
};
