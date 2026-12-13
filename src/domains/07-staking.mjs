import { encodeFunctionData, getAddress } from 'viem';
import { ABIS, CONTRACTS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { EIP1967_IMPL_SLOT, incentivClient, readContractSafe, wrapResult } from '../lib/clients.mjs';
import { formatAtomic, optInt, parseUint, reqAddress, sameAddr, ValidationError } from '../lib/math.mjs';

const ep = (slug, title, description, priceAtomic, inputSchema, exampleInput, handler) => ({
  id: `staking-${slug}`,
  domain: 'cent-staking',
  method: 'POST',
  path: `/incentiv/staking/${slug}`,
  title,
  description,
  priceAtomic,
  tags: ['incentiv', 'staking', 'cent', slug],
  inputSchema,
  exampleInput,
  handler
});

const SAMPLE_ADDR = '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB';

export const endpoints = [
  ep(
    'overview',
    'CENT Staking Contract Overview & TVL',
    'Reads StakingRewards Proxy live state: paused(), router(), bonusReserveAvailable(), WCENT staked TVL, and EIP-1967 implementation.',
    '1500',
    { type: 'object', properties: {} },
    {},
    async () => {
      const proxy = CONTRACTS.stakingRewardsProxy.address;
      const [slot, paused, router, bonusReserve, stakedWcent] = await Promise.all([
        incentivClient.getStorageAt({ address: proxy, slot: EIP1967_IMPL_SLOT }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'paused' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'router' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusReserveAvailable' }),
        readContractSafe(incentivClient, { address: CONTRACTS.wcent.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [proxy] })
      ]);
      const impl = getAddress('0x' + slot.slice(-40));
      return wrapResult('staking-overview', {}, {
        staking_proxy: proxy,
        implementation: impl,
        impl_matches_manifest: sameAddr(impl, CONTRACTS.stakingRewardsImpl.address),
        paused: Boolean(paused),
        router,
        bonus_reserve_wei: bonusReserve.toString(),
        bonus_reserve_cent: formatAtomic(bonusReserve, 18, 6),
        proxy_wcent_balance_wei: stakedWcent.toString(),
        proxy_wcent_balance_cent: formatAtomic(stakedWcent, 18, 6)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: proxy }]);
    }
  ),

  ep(
    'plans',
    'CENT Staking Plans & Bonus Rates',
    'Reads live StakingRewards constants for Flexible, 6-Month, and 12-Month staking plans and computes bonusFor(sampleAmountWei, plan).',
    '1500',
    { type: 'object', properties: { sampleAmountWei: { type: 'string' } } },
    { sampleAmountWei: '1000000000000000000000' },
    async (p) => {
      const proxy = CONTRACTS.stakingRewardsProxy.address;
      const sample = p.sampleAmountWei ? parseUint(p.sampleAmountWei, 'sampleAmountWei') : 1000n * (10n ** 18n);
      const [bps, flexApr, flexMax, flexTerm, flexCool, sixTerm, sixBps, twelveTerm, twelveBps, b0, b1, b2] = await Promise.all([
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'BPS' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'FLEXIBLE_APR_BPS' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'FLEXIBLE_MAX_BONUS_BPS' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'FLEXIBLE_TERM' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'FLEXIBLE_EXIT_COOLDOWN' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'SIX_MONTHS' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'SIX_MONTH_BONUS_BPS' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'TWELVE_MONTHS' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'TWELVE_MONTH_BONUS_BPS' }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusFor', args: [sample, 0] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusFor', args: [sample, 1] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusFor', args: [sample, 2] })
      ]);
      return wrapResult('staking-plans', { sampleAmountCent: formatAtomic(sample, 18, 6) }, {
        bps_denominator: bps.toString(),
        plans: [
          { plan_id: 0, name: 'Flexible', apr_bps: flexApr.toString(), max_bonus_bps: flexMax.toString(), term_seconds: flexTerm.toString(), exit_cooldown_seconds: flexCool.toString(), sample_bonus_cent: formatAtomic(b0, 18, 6) },
          { plan_id: 1, name: '6 Months', bonus_bps: sixBps.toString(), term_seconds: sixTerm.toString(), sample_bonus_cent: formatAtomic(b1, 18, 6) },
          { plan_id: 2, name: '12 Months', bonus_bps: twelveBps.toString(), term_seconds: twelveTerm.toString(), sample_bonus_cent: formatAtomic(b2, 18, 6) }
        ]
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: proxy }]);
    }
  ),

  ep(
    'position',
    'Inspect Staking Position by Account & ID',
    'Reads positionCount, positionStatus, isPrincipalClaimable, claimableBonus, and previewFlexibleExit for a given staker and positionId.',
    '1500',
    { type: 'object', properties: { account: { type: 'string' }, positionId: { type: 'integer' } }, required: ['account'] },
    { account: SAMPLE_ADDR, positionId: 0 },
    async (p) => {
      const account = getAddress(reqAddress(p, 'account'));
      const posId = BigInt(optInt(p, 'positionId', 0, 100000, 0));
      const proxy = CONTRACTS.stakingRewardsProxy.address;
      const count = await readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'positionCount', args: [account] });
      if (posId >= count) {
        return wrapResult('staking-position', { account, positionId: posId.toString() }, {
          account,
          position_count: count.toString(),
          exists: false
        }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: proxy }]);
      }
      const [status, claimablePrincipal, bonus, flexPreview] = await Promise.all([
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'positionStatus', args: [account, posId] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'isPrincipalClaimable', args: [account, posId] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'claimableBonus', args: [account, posId] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'previewFlexibleExit', args: [account, posId] }).catch(() => null)
      ]);
      return wrapResult('staking-position', { account, positionId: posId.toString() }, {
        account,
        position_count: count.toString(),
        exists: true,
        position_id: posId.toString(),
        principal_cent: formatAtomic(status[0], 18, 6),
        plan: Number(status[1]),
        deposited_at: status[2].toString(),
        unlock_time: status[3].toString(),
        released_cent: formatAtomic(status[4], 18, 6),
        claimable_cent: formatAtomic(status[5], 18, 6),
        principal_claimable: Boolean(claimablePrincipal),
        claimable_bonus_cent: formatAtomic(bonus, 18, 6),
        flexible_exit_preview: flexPreview ? { penalty_cent: formatAtomic(flexPreview[0], 18, 6), returned_cent: formatAtomic(flexPreview[1], 18, 6) } : null
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: proxy }]);
    }
  ),

  ep(
    'pending-rewards',
    'Aggregate Pending Staking Bonuses',
    'Iterates an account staking positions (up to 50) and sums exact integer claimableBonus in CENT.',
    '2000',
    { type: 'object', properties: { account: { type: 'string' } }, required: ['account'] },
    { account: SAMPLE_ADDR },
    async (p) => {
      const account = getAddress(reqAddress(p, 'account'));
      const proxy = CONTRACTS.stakingRewardsProxy.address;
      const count = await readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'positionCount', args: [account] });
      const n = Number(count > 50n ? 50n : count);
      const bonuses = await Promise.all(Array.from({ length: n }, (_, i) =>
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'claimableBonus', args: [account, BigInt(i)] })
      ));
      const totalWei = bonuses.reduce((a, b) => a + b, 0n);
      return wrapResult('staking-pending-rewards', { account }, {
        account,
        position_count: count.toString(),
        scanned_positions: n,
        total_claimable_bonus_wei: totalWei.toString(),
        total_claimable_bonus_cent: formatAtomic(totalWei, 18, 6)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: proxy }]);
    }
  ),

  ep(
    'router-config',
    'Verify StakingRouter & WCENT Pairing',
    'Reads StakingRouter.core() and StakingRouter.wcent() and verifies alignment with StakingRewards Proxy and WCENT.',
    '1000',
    { type: 'object', properties: {} },
    {},
    async () => {
      const router = CONTRACTS.stakingRouter.address;
      const [core, wcent] = await Promise.all([
        readContractSafe(incentivClient, { address: router, abi: ABIS.stakingRouter, functionName: 'core' }),
        readContractSafe(incentivClient, { address: router, abi: ABIS.stakingRouter, functionName: 'wcent' })
      ]);
      return wrapResult('staking-router-config', {}, {
        staking_router: router,
        core,
        core_matches_proxy: sameAddr(core, CONTRACTS.stakingRewardsProxy.address),
        wcent,
        wcent_matches_manifest: sameAddr(wcent, CONTRACTS.wcent.address)
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: router }]);
    }
  ),

  ep(
    'build-stake-calldata',
    'Build Unsigned CENT Stake Calldata',
    'Queries live bonusFor and scheduleFor on StakingRewards and builds unsigned WCENT.approve + StakingRewards.stake(amount, plan) calldata.',
    '2000',
    { type: 'object', properties: { amountWei: { type: 'string' }, plan: { type: 'integer' } }, required: ['amountWei', 'plan'] },
    { amountWei: '10000000000000000000', plan: 1 },
    async (p) => {
      const amount = parseUint(p.amountWei, 'amountWei');
      const plan = optInt(p, 'plan', 0, 2, 1);
      const now = BigInt(Math.floor(Date.now() / 1000));
      const proxy = CONTRACTS.stakingRewardsProxy.address;
      const [bonus, schedule] = await Promise.all([
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'bonusFor', args: [amount, plan] }),
        readContractSafe(incentivClient, { address: proxy, abi: ABIS.stakingRewards, functionName: 'scheduleFor', args: [now, plan] })
      ]);
      return wrapResult('staking-build-stake-calldata', { amountWei: amount.toString(), plan }, {
        unsigned: true,
        plan,
        amount_cent: formatAtomic(amount, 18, 6),
        projected_bonus_cent: formatAtomic(bonus, 18, 6),
        unlock_time: schedule[0].toString(),
        vesting_start: schedule[1].toString(),
        vesting_end: schedule[2].toString(),
        steps: [
          { to: CONTRACTS.wcent.address, value: '0', data: encodeFunctionData({ abi: ABIS.erc20, functionName: 'approve', args: [proxy, amount] }), action: 'approve_wcent' },
          { to: proxy, value: '0', data: encodeFunctionData({ abi: ABIS.stakingRewards, functionName: 'stake', args: [amount, plan] }), action: 'stake' }
        ]
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: proxy }]);
    }
  ),

  ep(
    'build-claim-calldata',
    'Build Unsigned Claim / Exit Staking Calldata',
    'Builds unsigned calldata for claimBonus, claimBonusNative, or requestFlexibleExit for a positionId.',
    '1500',
    { type: 'object', properties: { positionId: { type: 'integer' }, action: { type: 'string' } }, required: ['positionId'] },
    { positionId: 0, action: 'claimBonusNative' },
    async (p) => {
      const posId = BigInt(optInt(p, 'positionId', 0, 100000, 0));
      const action = String(p.action || 'claimBonusNative');
      if (!['claimBonus', 'claimBonusNative', 'requestFlexibleExit'].includes(action)) {
        throw new ValidationError('params.action must be claimBonus, claimBonusNative, or requestFlexibleExit');
      }
      const data = encodeFunctionData({ abi: ABIS.stakingRewards, functionName: action, args: [posId] });
      return wrapResult('staking-build-claim-calldata', { positionId: posId.toString(), action }, {
        unsigned: true,
        to: CONTRACTS.stakingRewardsProxy.address,
        value: '0',
        data,
        action
      }, [{ kind: 'abi', contract: CONTRACTS.stakingRewardsProxy.address }]);
    }
  ),

  ep(
    'build-wrap-wcent',
    'Build Unsigned CENT -> WCENT Wrap Calldata',
    'Builds unsigned WCENT.deposit() calldata with exact CENT value in wei.',
    '1000',
    { type: 'object', properties: { amountWei: { type: 'string' } }, required: ['amountWei'] },
    { amountWei: '1000000000000000000' },
    async (p) => {
      const amount = parseUint(p.amountWei, 'amountWei');
      return wrapResult('staking-build-wrap-wcent', { amountWei: amount.toString() }, {
        unsigned: true,
        to: CONTRACTS.wcent.address,
        value: amount.toString(),
        amount_cent: formatAtomic(amount, 18, 6),
        data: encodeFunctionData({ abi: ABIS.wcent, functionName: 'deposit' })
      }, [{ kind: 'abi', contract: CONTRACTS.wcent.address }]);
    }
  ),

  ep(
    'build-unwrap-wcent',
    'Build Unsigned WCENT -> CENT Unwrap Calldata',
    'Builds unsigned WCENT.withdraw(amountWei) calldata to unwrap WCENT back to native CENT.',
    '1000',
    { type: 'object', properties: { amountWei: { type: 'string' } }, required: ['amountWei'] },
    { amountWei: '1000000000000000000' },
    async (p) => {
      const amount = parseUint(p.amountWei, 'amountWei');
      return wrapResult('staking-build-unwrap-wcent', { amountWei: amount.toString() }, {
        unsigned: true,
        to: CONTRACTS.wcent.address,
        value: '0',
        amount_cent: formatAtomic(amount, 18, 6),
        data: encodeFunctionData({ abi: ABIS.wcent, functionName: 'withdraw', args: [amount] })
      }, [{ kind: 'abi', contract: CONTRACTS.wcent.address }]);
    }
  ),

  ep(
    'fee-distributor',
    'Incentiv+ FeeDistributor State & Claim Check',
    'Reads live FeeDistributor Proxy state: currentRoot, lastBlockNumber, paused, owner, native CENT / WCENT balances, and claimed(account).',
    '1500',
    { type: 'object', properties: { account: { type: 'string' } } },
    { account: SAMPLE_ADDR },
    async (p) => {
      const fd = CONTRACTS.feeDistributorProxy.address;
      const acct = p.account ? getAddress(reqAddress(p, 'account')) : null;
      const [root, lastBlk, paused, owner, centBal, wcentBal, claimed] = await Promise.all([
        readContractSafe(incentivClient, { address: fd, abi: ABIS.feeDistributor, functionName: 'currentRoot' }),
        readContractSafe(incentivClient, { address: fd, abi: ABIS.feeDistributor, functionName: 'lastBlockNumber' }),
        readContractSafe(incentivClient, { address: fd, abi: ABIS.feeDistributor, functionName: 'paused' }),
        readContractSafe(incentivClient, { address: fd, abi: ABIS.feeDistributor, functionName: 'owner' }),
        incentivClient.getBalance({ address: fd }),
        readContractSafe(incentivClient, { address: CONTRACTS.wcent.address, abi: ABIS.erc20, functionName: 'balanceOf', args: [fd] }),
        acct ? readContractSafe(incentivClient, { address: fd, abi: ABIS.feeDistributor, functionName: 'claimed', args: [acct] }) : null
      ]);
      return wrapResult('staking-fee-distributor', { account: acct }, {
        fee_distributor: fd,
        current_root: root,
        last_block_number: lastBlk.toString(),
        paused: Boolean(paused),
        owner,
        native_cent_balance: formatAtomic(centBal, 18, 6),
        wcent_balance: formatAtomic(wcentBal, 18, 6),
        ...(acct ? { account_claimed_wei: claimed.toString(), account_claimed_cent: formatAtomic(claimed, 18, 6) } : {})
      }, [{ kind: 'rpc', url: INCENTIV_CHAIN.rpcUrl, contract: fd }]);
    }
  )
];
