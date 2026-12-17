import { decodeFunctionData, encodeFunctionData, getAddress, keccak256, parseAbi, toHex } from 'viem';
import { ABIS, CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { bundlerRpc, incentivClient, readContractSafe, wrapResult, ZERO32 } from '../lib/clients.mjs';
import { formatAtomic, optInt, parseUint, reqAddress, reqHash32, reqHex, ValidationError } from '../lib/math.mjs';
import { computeUserOpHash, decodeUserOpCalldata, paymentNonceKey } from '../lib/x402-gate.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `aa-${slug}`,
  domain: 'account-abstraction',
  method: 'POST',
  path: `/incentiv/aa/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'account-abstraction', 'erc4337', slug],
  inputSchema,
  exampleInput,
  handler
});

const SAMPLE_OWNER = '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB';
const SAMPLE_SA = '0xa25adE464ad001faddfBF38EA3ba668177Beda9b';

export const endpoints = [
  ep(
    'derive-smart-account',
    'Derive Incentiv Smart Account',
    'Deterministically derives the ERC-4337 v0.7 smart-account address for an owner EOA via Incentiv AccountFactory and checks on-chain deployment.',
    '1000',
    { type: 'object', properties: { owner: { type: 'string' }, salt: { type: 'string' } }, required: ['owner'] },
    { owner: SAMPLE_OWNER, salt: '0' },
    async (p) => {
      const owner = getAddress(reqAddress(p, 'owner'));
      const salt = p.salt !== undefined ? parseUint(p.salt, 'salt', { allowZero: true }) : 0n;
      const smartAccount = getAddress(await readContractSafe(incentivClient, {
        address: CONTRACTS.accountFactory.address,
        abi: ABIS.accountFactory,
        functionName: 'getAddress',
        args: [owner, [ZERO32, ZERO32], salt]
      }, 'AccountFactory.getAddress'));
      const [code, isFactory] = await Promise.all([
        incentivClient.getCode({ address: smartAccount }),
        readContractSafe(incentivClient, {
          address: CONTRACTS.accountFactory.address,
          abi: ABIS.accountFactory,
          functionName: 'isDeployedByFactory',
          args: [smartAccount]
        }, 'AccountFactory.isDeployedByFactory').catch(() => false)
      ]);
      const deployed = Boolean(code && code !== '0x');
      return wrapResult('aa-derive-smart-account', { owner, salt: salt.toString() }, {
        owner,
        salt: salt.toString(),
        smart_account: smartAccount,
        deployed,
        deployed_by_factory: Boolean(isFactory),
        factory: CONTRACTS.accountFactory.address,
        account_version: INCENTIV_CHAIN.accountVersion
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.accountFactory.address }]);
    }
  ),

  ep(
    'account-status',
    'Smart Account Live Status',
    'Returns deployment status, factory verification, on-chain owner, EntryPoint nonce and deposit, native CENT, and USDC balance for a smart account.',
    '2000',
    { type: 'object', properties: { smartAccount: { type: 'string' }, nonceKey: { type: 'string' } }, required: ['smartAccount'] },
    { smartAccount: SAMPLE_SA, nonceKey: '0' },
    async (p) => {
      const sa = getAddress(reqAddress(p, 'smartAccount'));
      const nonceKey = p.nonceKey !== undefined ? parseUint(p.nonceKey, 'nonceKey', { allowZero: true }) : 0n;
      const [code, isFactory, centBal, usdcBal, epDeposit, epNonce] = await Promise.all([
        incentivClient.getCode({ address: sa }),
        readContractSafe(incentivClient, { address: CONTRACTS.accountFactory.address, abi: ABIS.accountFactory, functionName: 'isDeployedByFactory', args: [sa] }).catch(() => false),
        incentivClient.getBalance({ address: sa }),
        readContractSafe(incentivClient, { address: CANONICAL_TOKENS.USDC.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [sa] }),
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'balanceOf', args: [sa] }),
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'getNonce', args: [sa, nonceKey] })
      ]);
      const deployed = Boolean(code && code !== '0x');
      const owner = deployed ? await readContractSafe(incentivClient, { address: sa, abi: ABIS.account, functionName: 'owner' }).catch(() => null) : null;
      return wrapResult('aa-account-status', { smartAccount: sa }, {
        smart_account: sa,
        deployed,
        deployed_by_factory: Boolean(isFactory),
        owner,
        cent_wei: centBal.toString(),
        cent_formatted: formatAtomic(centBal, 18, 6),
        usdc_atomic: usdcBal.toString(),
        usdc_formatted: formatAtomic(usdcBal, 6, 6),
        entrypoint_deposit_wei: epDeposit.toString(),
        nonce_key: nonceKey.toString(),
        entrypoint_nonce: epNonce.toString(),
        entrypoint: CONTRACTS.entryPoint.address
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'account-owner',
    'Read Smart Account Owner',
    'Reads the on-chain owner() of a deployed Incentiv smart account and checks bytecode presence.',
    '1000',
    { type: 'object', properties: { smartAccount: { type: 'string' } }, required: ['smartAccount'] },
    { smartAccount: SAMPLE_SA },
    async (p) => {
      const sa = getAddress(reqAddress(p, 'smartAccount'));
      const code = await incentivClient.getCode({ address: sa });
      if (!code || code === '0x') {
        return wrapResult('aa-account-owner', { smartAccount: sa }, { smart_account: sa, deployed: false, owner: null }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
      }
      const owner = await readContractSafe(incentivClient, { address: sa, abi: ABIS.account, functionName: 'owner' }, 'Account.owner');
      return wrapResult('aa-account-owner', { smartAccount: sa }, { smart_account: sa, deployed: true, owner: getAddress(owner) }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: sa }]);
    }
  ),

  ep(
    'account-nonce',
    'Read EntryPoint Nonce Lane',
    'Reads EntryPoint v0.7 getNonce(sender, key) directly or derives the x402 deadline-bound nonce key from (paymentId, validUntil).',
    '1000',
    { type: 'object', properties: { sender: { type: 'string' }, key: { type: 'string' }, paymentId: { type: 'string' }, validUntil: { type: 'integer' } }, required: ['sender'] },
    { sender: SAMPLE_SA, key: '0' },
    async (p) => {
      const sender = getAddress(reqAddress(p, 'sender'));
      let key;
      let mode = 'explicit';
      if (p.paymentId !== undefined && p.validUntil !== undefined) {
        const pid = reqHash32(p, 'paymentId');
        const vu = optInt(p, 'validUntil', 1, 9_999_999_999, null);
        if (vu === null) throw new ValidationError('params.validUntil must be a positive integer');
        key = paymentNonceKey(pid, vu);
        mode = 'x402_payment_lane';
      } else {
        key = p.key !== undefined ? parseUint(p.key, 'key', { allowZero: true }) : 0n;
      }
      const nonce = await readContractSafe(incentivClient, {
        address: CONTRACTS.entryPoint.address,
        abi: ABIS.entryPoint,
        functionName: 'getNonce',
        args: [sender, key]
      }, 'EntryPoint.getNonce');
      return wrapResult('aa-account-nonce', { sender, mode }, {
        sender,
        mode,
        nonce_key: key.toString(),
        nonce_key_hex: toHex(key),
        full_nonce: nonce.toString(),
        full_nonce_hex: toHex(nonce),
        sequence: (nonce & ((1n << 64n) - 1n)).toString()
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.entryPoint.address }]);
    }
  ),

  ep(
    'entrypoint-deposit',
    'EntryPoint Deposit Balance',
    'Queries EntryPoint v0.7 balanceOf(account) to check prefunded gas deposits in CENT.',
    '1000',
    { type: 'object', properties: { account: { type: 'string' } }, required: ['account'] },
    { account: CONTRACTS.unifiedTokenPaymaster.address },
    async (p) => {
      const account = getAddress(reqAddress(p, 'account'));
      const deposit = await readContractSafe(incentivClient, {
        address: CONTRACTS.entryPoint.address,
        abi: ABIS.entryPoint,
        functionName: 'balanceOf',
        args: [account]
      }, 'EntryPoint.balanceOf');
      return wrapResult('aa-entrypoint-deposit', { account }, {
        account,
        entrypoint: CONTRACTS.entryPoint.address,
        deposit_wei: deposit.toString(),
        deposit_cent: formatAtomic(deposit, 18, 6)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: CONTRACTS.entryPoint.address }]);
    }
  ),

  ep(
    'beacon-version-check',
    'Verify AA Core Bytecode Hashes',
    'Reads live bytecode from EntryPoint, AccountFactory, AccountBeacon, and AccountImplementation on Incentiv and compares keccak256 hashes against pinned mainnet manifest values.',
    '1500',
    { type: 'object', properties: {} },
    {},
    async () => {
      const targets = [
        ['entryPoint', CONTRACTS.entryPoint],
        ['accountFactory', CONTRACTS.accountFactory],
        ['accountBeacon', CONTRACTS.accountBeacon],
        ['accountImplementation', CONTRACTS.accountImplementation]
      ];
      const checks = await Promise.all(targets.map(async ([name, cfg]) => {
        const code = await incentivClient.getCode({ address: cfg.address });
        const hash = code && code !== '0x' ? keccak256(code) : null;
        return {
          name,
          address: cfg.address,
          has_code: Boolean(hash),
          live_code_hash: hash,
          expected_code_hash: cfg.codeHash,
          matches_pinned: hash === cfg.codeHash
        };
      }));
      return wrapResult('aa-beacon-version-check', {}, {
        account_version: INCENTIV_CHAIN.accountVersion,
        all_verified: checks.every((c) => c.matches_pinned),
        contracts: checks
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'build-transfer-userop',
    'Build Unsigned Transfer UserOperation',
    'Builds an unsigned ERC-4337 v0.7 executeBatch UserOperation for an ERC-20 transfer (or native CENT transfer) and computes its EntryPoint v0.7 sign_hash.',
    '2000',
    { type: 'object', properties: { owner: { type: 'string' }, to: { type: 'string' }, amountAtomic: { type: 'string' }, token: { type: 'string' } }, required: ['owner', 'to', 'amountAtomic'] },
    { owner: SAMPLE_OWNER, to: CONTRACTS.entryPoint.address, amountAtomic: '1000', token: 'USDC' },
    async (p) => {
      const owner = getAddress(reqAddress(p, 'owner'));
      const to = getAddress(reqAddress(p, 'to'));
      const amount = parseUint(p.amountAtomic, 'amountAtomic');
      const tokenInput = p.token || 'USDC';
      const sender = getAddress(await readContractSafe(incentivClient, {
        address: CONTRACTS.accountFactory.address,
        abi: ABIS.accountFactory,
        functionName: 'getAddress',
        args: [owner, [ZERO32, ZERO32], 0n]
      }));
      const [code, nonce, blk] = await Promise.all([
        incentivClient.getCode({ address: sender }),
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'getNonce', args: [sender, 0n] }),
        incentivClient.getBlock({ blockTag: 'latest' })
      ]);
      const deployed = Boolean(code && code !== '0x');
      const tokenAddr = tokenInput.toUpperCase() === 'CENT' ? null : (CANONICAL_TOKENS[tokenInput.toUpperCase()]?.address || reqAddress({ token: tokenInput }, 'token'));
      const callData = tokenAddr
        ? encodeFunctionData({
            abi: ABIS.account,
            functionName: 'executeBatch',
            args: [[tokenAddr], [0n], [encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [to, amount] })]]
          })
        : encodeFunctionData({ abi: ABIS.account, functionName: 'executeBatch', args: [[to], [amount], ['0x']] });

      const tip = 1_000_000_000n;
      const baseFee = blk.baseFeePerGas || 30_000_000_000_000n;
      const op = {
        sender,
        nonce,
        ...(deployed ? {} : {
          factory: CONTRACTS.accountFactory.address,
          factoryData: encodeFunctionData({ abi: ABIS.accountFactory, functionName: 'createAccount', args: [owner, [ZERO32, ZERO32], 0n] })
        }),
        callData,
        callGasLimit: 180000n,
        verificationGasLimit: deployed ? 120000n : 350000n,
        preVerificationGas: 60000n,
        maxFeePerGas: baseFee * 2n + tip,
        maxPriorityFeePerGas: tip,
        signature: '0x'
      };
      const signHash = computeUserOpHash(op);
      return wrapResult('aa-build-transfer-userop', { owner, to, token: tokenInput }, {
        unsigned: true,
        signing_scheme: INCENTIV_CHAIN.signingScheme,
        sign_hash: signHash,
        sender,
        deployed,
        user_operation: {
          sender: op.sender,
          nonce: toHex(op.nonce),
          ...(op.factory ? { factory: op.factory, factoryData: op.factoryData } : {}),
          callData: op.callData,
          callGasLimit: toHex(op.callGasLimit),
          verificationGasLimit: toHex(op.verificationGasLimit),
          preVerificationGas: toHex(op.preVerificationGas),
          maxFeePerGas: toHex(op.maxFeePerGas),
          maxPriorityFeePerGas: toHex(op.maxPriorityFeePerGas),
          signature: '0x'
        }
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'build-batch-userop',
    'Build Unsigned Multi-Call UserOperation',
    'Builds an unsigned ERC-4337 v0.7 executeBatch UserOperation from up to 8 {to, valueWei, data} calls and computes EntryPoint v0.7 sign_hash.',
    '2500',
    { type: 'object', properties: { owner: { type: 'string' }, calls: { type: 'array' } }, required: ['owner', 'calls'] },
    { owner: SAMPLE_OWNER, calls: [{ to: CANONICAL_TOKENS.USDC.address, valueWei: '0', data: '0xa9059cbb0000000000000000000000008f6db4e660c37a60dbeded5d7bf1716b9468f4b900000000000000000000000000000000000000000000000000000000000003e8' }] },
    async (p) => {
      const owner = getAddress(reqAddress(p, 'owner'));
      if (!Array.isArray(p.calls) || p.calls.length === 0 || p.calls.length > 8) {
        throw new ValidationError('params.calls must be an array of 1 to 8 calls');
      }
      const dest = p.calls.map((c, i) => getAddress(reqAddress(c, 'to')));
      const value = p.calls.map((c) => (c.valueWei !== undefined ? parseUint(c.valueWei, 'valueWei', { allowZero: true }) : 0n));
      const func = p.calls.map((c) => (c.data ? reqHex({ data: c.data }, 'data') : '0x'));
      const sender = getAddress(await readContractSafe(incentivClient, {
        address: CONTRACTS.accountFactory.address,
        abi: ABIS.accountFactory,
        functionName: 'getAddress',
        args: [owner, [ZERO32, ZERO32], 0n]
      }));
      const [code, nonce, blk] = await Promise.all([
        incentivClient.getCode({ address: sender }),
        readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'getNonce', args: [sender, 0n] }),
        incentivClient.getBlock({ blockTag: 'latest' })
      ]);
      const deployed = Boolean(code && code !== '0x');
      const callData = encodeFunctionData({ abi: ABIS.account, functionName: 'executeBatch', args: [dest, value, func] });
      const tip = 1_000_000_000n;
      const baseFee = blk.baseFeePerGas || 30_000_000_000_000n;
      const op = {
        sender,
        nonce,
        ...(deployed ? {} : {
          factory: CONTRACTS.accountFactory.address,
          factoryData: encodeFunctionData({ abi: ABIS.accountFactory, functionName: 'createAccount', args: [owner, [ZERO32, ZERO32], 0n] })
        }),
        callData,
        callGasLimit: BigInt(120000 + p.calls.length * 80000),
        verificationGasLimit: deployed ? 120000n : 350000n,
        preVerificationGas: 60000n,
        maxFeePerGas: baseFee * 2n + tip,
        maxPriorityFeePerGas: tip,
        signature: '0x'
      };
      const signHash = computeUserOpHash(op);
      return wrapResult('aa-build-batch-userop', { owner, callCount: p.calls.length }, {
        unsigned: true,
        sign_hash: signHash,
        sender,
        deployed,
        user_operation: {
          sender: op.sender,
          nonce: toHex(op.nonce),
          ...(op.factory ? { factory: op.factory, factoryData: op.factoryData } : {}),
          callData: op.callData,
          callGasLimit: toHex(op.callGasLimit),
          verificationGasLimit: toHex(op.verificationGasLimit),
          preVerificationGas: toHex(op.preVerificationGas),
          maxFeePerGas: toHex(op.maxFeePerGas),
          maxPriorityFeePerGas: toHex(op.maxPriorityFeePerGas),
          signature: '0x'
        }
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl }]);
    }
  ),

  ep(
    'estimate-userop-gas',
    'Estimate UserOperation Gas via Bundler',
    'Queries Incentiv Bundler eth_supportedEntryPoints and estimates gas via eth_estimateUserOperationGas for a supplied or sample UserOperation.',
    '2500',
    { type: 'object', properties: { sender: { type: 'string' }, callData: { type: 'string' }, userOperation: { type: 'object' } } },
    { sender: SAMPLE_SA },
    async (p) => {
      const supported = await bundlerRpc('eth_supportedEntryPoints', []);
      let wire = p.userOperation;
      if (!wire) {
        const sender = getAddress(reqAddress(p, 'sender', SAMPLE_SA));
        const [nonce, blk] = await Promise.all([
          readContractSafe(incentivClient, { address: CONTRACTS.entryPoint.address, abi: ABIS.entryPoint, functionName: 'getNonce', args: [sender, 0n] }),
          incentivClient.getBlock({ blockTag: 'latest' })
        ]);
        const callData = p.callData
          ? reqHex(p, 'callData')
          : encodeFunctionData({ abi: ABIS.account, functionName: 'executeBatch', args: [[CANONICAL_TOKENS.USDC.address], [0n], [encodeFunctionData({ abi: ABIS.erc20, functionName: 'transfer', args: [sender, 1000n] })]] });
        const tip = 1_000_000_000n;
        const baseFee = blk.baseFeePerGas || 30_000_000_000_000n;
        wire = {
          sender,
          nonce: toHex(nonce),
          callData,
          callGasLimit: '0x0',
          verificationGasLimit: '0x0',
          preVerificationGas: '0x0',
          maxFeePerGas: toHex(baseFee * 2n + tip),
          maxPriorityFeePerGas: toHex(tip),
          signature: '0x' + '00'.repeat(65)
        };
      }
      const est = await bundlerRpc('eth_estimateUserOperationGas', [wire, CONTRACTS.entryPoint.address]);
      return wrapResult('aa-estimate-userop-gas', { sender: wire.sender }, {
        bundler: INCENTIV_CHAIN.bundlerUrl,
        supported_entrypoints: supported,
        estimation: est
      }, [{ kind: 'bundler', url: INCENTIV_CHAIN.bundlerUrl }]);
    }
  ),

  ep(
    'decode-userop-calldata',
    'Decode & Verify Canonical UserOp Calldata',
    'Canonically decodes Incentiv Smart Account execute/executeBatch calldata, rejecting trailing bytes or array mismatches and decoding inner ERC-20 transfer/approve calls.',
    '1000',
    { type: 'object', properties: { callData: { type: 'string' } }, required: ['callData'] },
    { callData: '0x47e1da2a000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000000100000000000000000000000016e43840d8d79896a389a3de85ab0b0210c0568500000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000044a9059cbb0000000000000000000000008f6db4e660c37a60dbeded5d7bf1716b9468f4b900000000000000000000000000000000000000000000000000000000000007d000000000000000000000000000000000000000000000000000000000' },
    async (p) => {
      const callData = reqHex(p, 'callData');
      let calls;
      let canonical = false;
      try {
        calls = decodeUserOpCalldata(callData);
        const reencoded = encodeFunctionData({
          abi: ABIS.account,
          functionName: 'executeBatch',
          args: [calls.map((c) => c.to), calls.map((c) => BigInt(c.value)), calls.map((c) => c.data)]
        });
        canonical = reencoded.toLowerCase() === callData.toLowerCase();
      } catch (e) {
        try {
          const single = decodeFunctionData({ abi: ABIS.account, data: callData });
          if (single.functionName !== 'execute') throw e;
          calls = [{ to: single.args[0], value: single.args[1].toString(), data: single.args[2], decoded: null }];
          canonical = encodeFunctionData({ abi: ABIS.account, functionName: 'execute', args: single.args }).toLowerCase() === callData.toLowerCase();
        } catch {
          throw new ValidationError('callData is not canonical Incentiv execute or executeBatch calldata');
        }
      }
      return wrapResult('aa-decode-userop-calldata', {}, {
        canonical,
        call_count: calls.length,
        calls
      }, [{ kind: 'local-abi', contract: CONTRACTS.accountImplementation.address }]);
    }
  )
];
