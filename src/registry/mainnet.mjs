import { parseAbi } from 'viem';

export const INCENTIV_CHAIN = Object.freeze({
  id: 24101,
  network: 'eip155:24101',
  name: 'Incentiv Mainnet',
  nativeSymbol: 'CENT',
  nativeDecimals: 18,
  genesisHash: '0x08c68c7667787a081a2bef5ddae2f09b968f2ac6a873929cae4591c475376c73',
  rpcUrl: process.env.INCENTIV_RPC_URL || 'https://rpc.incentiv.io',
  bundlerUrl: process.env.INCENTIV_BUNDLER_URL || 'https://bundler.incentiv.io',
  facilitatorUrl: (process.env.INCENTIV_FACILITATOR_URL || 'https://x402.incentiv.io').replace(/\/+$/, ''),
  explorerApiUrl: (process.env.INCENTIV_EXPLORER_URL || 'https://explorer.incentiv.io/api/v2').replace(/\/+$/, ''),
  explorerWebUrl: 'https://explorer.incentiv.io',
  bridgeUrl: 'https://bridge.incentiv.io',
  accountVersion: 'incentiv-account-beacon-v2.1.0',
  signingScheme: 'eip191-userop-hash'
});

export const CONTRACTS = Object.freeze({
  entryPoint: { address: '0x3eC61c5633BBD7Afa9144C6610930489736a72d4', codeHash: '0x97da451e93d5ba9d03c3836202d4df0163e01e4b1745e3273cfecc17c8429e39' },
  accountFactory: { address: '0xfED842F3C1d054361A840AE863C0b72db5CB2a32', codeHash: '0x8374c98862ec868c31a4e4c7a5863566d6ddb61d84366bc3d955b80607391043' },
  accountBeacon: { address: '0xB9a84EAEb76B7DC93b77d39b607f4A41CD93eb6e', codeHash: '0xbb22ddcad6a8ddd5e8b09175f081c28301aa8ea1fe63228be028c0b672b24467' },
  accountImplementation: { address: '0x7F9Ff738B524a6A053Eb7bA1b89B37aF1CFE74c7', codeHash: '0xa87d658235db0e2931489cfd336bb9c93c0ebd4ccefae047f513356056cfc62a' },
  contractRegistry: { address: '0x8E009Df4519c14D7D758F955993413F2e68CAB3E', codeHash: '0x07766f6a826cf83280df44310e4cc34d423fbc47df3bafaad89c06b4adf111d9' },
  contractFactory: { address: '0x6487de167e5330c15D28a98338bde91083D2897e' },
  transferGate: { address: '0x66F51d740d0Ab781bc525B52d0d35D0585086Aa1', codeHash: '0x1fde723e898da8782a8c02b649ec73f9a4b3fd523eef63aab7904565c3696c14' },
  unifiedTokenPaymaster: { address: '0x43000f785EB43BcB4961C5c70276eD00e088972c', codeHash: '0xe5e3693157141608a301682c8c228c0277eac7efc0b98b57f874ca49752b5fd8' },
  bulkBalanceReader: { address: '0x1e7c87e0719400EF9e7433d09f6f98fB3994993f', codeHash: '0xccbce0243522088d764f5dbeeed2b075220360c8f7d4d24b7d7531c1a0d2d61a' },
  feeDistributorProxy: { address: '0x9a86f26E7eC81A9e4d97bE2200fa7b66A82046B2' },
  feeDistributorImpl: { address: '0x27Ae6879b2A10c7b1E97Ee210c2aC5896c5Aee4d' },
  multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
  agentRegistryProxy: { address: '0x1Be49e07439A4c3B1B95E1A9ba1031f477306012', codeHash: '0x4d78afc4fac1f8c56b5da7c159488ee7ad9546625faa0490b7c1b7bf156e9d1e' },
  agentRegistryImpl: { address: '0xCdffb4A784ed210a374AFa33f1eA6936C6e78c0D', codeHash: '0x464364fc2fac82b2fb733c67242e5d4185d3013705f8625e80ecf44554e0c6b3' },
  stakingRewardsProxy: { address: '0xf6143053C1396A290aec8E81C130b93d28d92C4a' },
  stakingRewardsImpl: { address: '0x8634eDF8330334ad13Bbfac47a6d7E96C9535CBb' },
  stakingRouter: { address: '0x4A3ca54682Ad0042F52a3Dd58f7b2063B0921040' },
  wcent: { address: '0xB0f0A14A50F14dc9e6476d61C00cF0375Dd4EB04', codeHash: '0x04c2243ad89ba77fa8808d188fb15d27406e07e63058f114bc38f0dac43ca622' },
  dexFactory: { address: '0x766A315502B1f9869C0E2A19aEA6D6f55b0ad108' },
  swapRouter: { address: '0x4a66A8bA9704DD06fE52A027f2B16a3F5D11B048', codeHash: '0xe8575d07353b8c1559ec2e95a32238f4c148b4724a3b45c1a745ea8947ba2609' },
  quoterV3: { address: '0x1d317fFfBc3Bda5aA06F9f8f506e8C6082dC415A', codeHash: '0xd8f926f997871a503c460e053e2611ff1c6a356ea18df43892be926f08a00ce6' },
  positionManager: { address: '0x800f7a6028EED5EA0e89a7C3799e13B5DE4f1D28' },
  hyperlaneMailbox: { address: '0x3a464f746D23Ab22155710f44dB16dcA53e0775E' },
  redstoneAdapter: { address: '0xb4fe9028A4D4D8B3d00e52341F2BB0798860532C' },
  redstoneEth: { address: '0xeC7C6AdcC867E1C22713D14797339750E36538E4' },
  redstoneBtc: { address: '0x98DC6E90D4c2f212ed9d124aD2aFBa4833268633' }
});

export const CANONICAL_TOKENS = Object.freeze({
  USDC: { symbol: 'USDC', name: 'USD Coin', address: '0x16e43840d8D79896A389a3De85aB0B0210C05685', decimals: 6, bridged: true, codeHash: '0x12d65d137a79c184284b3b740ec6ccfc153fae6b7e34153a21cd793ddd8f9d9f' },
  USDT: { symbol: 'USDT', name: 'Tether USD', address: '0x39b076b5d23F588690D480af3Bf820edad31a4bB', decimals: 6, bridged: true, codeHash: '0x12d65d137a79c184284b3b740ec6ccfc153fae6b7e34153a21cd793ddd8f9d9f' },
  WETH: { symbol: 'WETH', name: 'Wrapped Ether', address: '0x3e425317dB7BaC8077093117081b40d9b46F29cb', decimals: 18, bridged: true, codeHash: '0x12d65d137a79c184284b3b740ec6ccfc153fae6b7e34153a21cd793ddd8f9d9f' },
  WBTC: { symbol: 'WBTC', name: 'Wrapped BTC', address: '0x0292593D416Cb765E0e8FF77b32fA7e465958FEE', decimals: 8, bridged: true, codeHash: '0x12d65d137a79c184284b3b740ec6ccfc153fae6b7e34153a21cd793ddd8f9d9f' },
  SOL: { symbol: 'SOL', name: 'Solana', address: '0xfaC24134dbc4b00Ee11114eCDFE6397f389203E3', decimals: 9, bridged: true, codeHash: '0x12d65d137a79c184284b3b740ec6ccfc153fae6b7e34153a21cd793ddd8f9d9f' },
  WCENT: { symbol: 'WCENT', name: 'Wrapped CENT', address: '0xB0f0A14A50F14dc9e6476d61C00cF0375Dd4EB04', decimals: 18, bridged: false, codeHash: '0x04c2243ad89ba77fa8808d188fb15d27406e07e63058f114bc38f0dac43ca622' },
  MEME: { symbol: 'MEME', name: 'MEME', address: '0x409338f33939a8CEE41F0aFA3019e3ACF47C8256', decimals: 18, bridged: false }
});

export const FINANT_RESERVES = Object.freeze([
  { asset: 'USDC', decimals: 6, supplyToken: '0xc530B805E400392B095b333b607A2a281C0dC0e3', debtToken: '0xB562bb5A64B34EcE7eB14114C293613D9a094F08' },
  { asset: 'USDT', decimals: 6, supplyToken: '0xd88B7D38E8C206545BF791Cffb5C73be8Ade8B6e', debtToken: '0xA8419aC7553355c0B861C69B0D24E9eCA7319682' },
  { asset: 'WETH', decimals: 18, supplyToken: '0xa6DD370B6D62422ae3c47e02D91171127D291fB7', debtToken: '0xF20048fCE84c35F7477762279e25269878D6c5d7' },
  { asset: 'WBTC', decimals: 8, supplyToken: '0x4255a1070518469aA49f2C2519F81edd74Fb3b00', debtToken: null }
]);

export const DEX_POOLS = Object.freeze([
  { name: 'USDC/WCENT', fee: 3000, address: '0xf9884c2A1749b0a02ce780aDE437cBaDFA3a961D', tokenA: 'USDC', tokenB: 'WCENT' },
  { name: 'USDT/WCENT', fee: 3000, address: '0xd1da5c73eB5b498Dea4224267FEeA3A3dE82BA4E', tokenA: 'USDT', tokenB: 'WCENT' },
  { name: 'WETH/WCENT', fee: 3000, address: '0xCC00489ECd4B60141DAb86c6aa44e7697c6923E6', tokenA: 'WETH', tokenB: 'WCENT' },
  { name: 'SOL/WCENT', fee: 3000, address: '0x40D6b92323493adB118EFB945D26c8bf09d37B9A', tokenA: 'SOL', tokenB: 'WCENT' },
  { name: 'MEME/WCENT', fee: 3000, address: '0xb58d75D42B80C79B4835F6a040E9f4578193AD78', tokenA: 'MEME', tokenB: 'WCENT' }
]);

export const REMOTE_CHAINS = Object.freeze({
  ethereum: { key: 'ethereum', name: 'Ethereum', chainId: 1, domain: 1, nativeSymbol: 'ETH', rpcUrl: 'https://ethereum-rpc.publicnode.com' },
  base: { key: 'base', name: 'Base', chainId: 8453, domain: 8453, nativeSymbol: 'ETH', rpcUrl: 'https://mainnet.base.org' },
  arbitrum: { key: 'arbitrum', name: 'Arbitrum One', chainId: 42161, domain: 42161, nativeSymbol: 'ETH', rpcUrl: 'https://arbitrum-one-rpc.publicnode.com' },
  optimism: { key: 'optimism', name: 'OP Mainnet', chainId: 10, domain: 10, nativeSymbol: 'ETH', rpcUrl: 'https://optimism-rpc.publicnode.com' },
  bsc: { key: 'bsc', name: 'BNB Smart Chain', chainId: 56, domain: 56, nativeSymbol: 'BNB', rpcUrl: 'https://bsc-rpc.publicnode.com' },
  polygon: { key: 'polygon', name: 'Polygon', chainId: 137, domain: 137, nativeSymbol: 'POL', rpcUrl: 'https://polygon-bor-rpc.publicnode.com' }
});

export const BRIDGE_ROUTES = Object.freeze([
  { symbol: 'USDC', remoteChain: 'ethereum', decimals: 6, remoteToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', remoteRouter: '0x8918b0186136130FE8e02bfB221f23cbBbCDDE07', incentivToken: CANONICAL_TOKENS.USDC.address },
  { symbol: 'USDC', remoteChain: 'base', decimals: 6, remoteToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', remoteRouter: '0xBBDE7EFB7a1AB3ED9122a14b33dC5C07D982367E', incentivToken: CANONICAL_TOKENS.USDC.address },
  { symbol: 'USDC', remoteChain: 'arbitrum', decimals: 6, remoteToken: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', remoteRouter: '0x67E26775847da2c066415d7F46fbEEc5C70F6a89', incentivToken: CANONICAL_TOKENS.USDC.address },
  { symbol: 'USDC', remoteChain: 'optimism', decimals: 6, remoteToken: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', remoteRouter: '0xBb099fc67423e5173286cC5144e85A6aaa7737bF', incentivToken: CANONICAL_TOKENS.USDC.address },
  { symbol: 'USDC', remoteChain: 'polygon', decimals: 6, remoteToken: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', remoteRouter: '0x7022CffD405960c1B98fEB84DD03c29Cc1053f61', incentivToken: CANONICAL_TOKENS.USDC.address },
  { symbol: 'USDT', remoteChain: 'ethereum', decimals: 6, remoteToken: '0xdAC17F958D2ee523a2206206994597C13D831ec7', remoteRouter: '0x7a1E026306164e22e0746D0097B92AFcfcc45BA6', incentivToken: CANONICAL_TOKENS.USDT.address },
  { symbol: 'WETH', remoteChain: 'ethereum', decimals: 18, remoteToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', remoteRouter: '0xAcCd04AC22BDdC7E262D507d6f2ffca540DADd42', incentivToken: CANONICAL_TOKENS.WETH.address },
  { symbol: 'WBTC', remoteChain: 'ethereum', decimals: 8, remoteToken: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', remoteRouter: '0x6cFC3e0579F3706E6f2E4BC039e8372b868F3CA5', incentivToken: CANONICAL_TOKENS.WBTC.address },
  { symbol: 'CENT', remoteChain: 'ethereum', decimals: 18, remoteToken: '0xBBDE7EFB7a1AB3ED9122a14b33dC5C07D982367E', remoteRouter: '0xBBDE7EFB7a1AB3ED9122a14b33dC5C07D982367E', incentivToken: null },
  { symbol: 'CENT', remoteChain: 'bsc', decimals: 18, remoteToken: '0x1E9A8531548aEd9b7fb83e80eF66422d182998C3', remoteRouter: '0x1E9A8531548aEd9b7fb83e80eF66422d182998C3', incentivToken: null }
]);

export const TRANSFER_GATE_REASONS = Object.freeze([
  'APPROVED',
  'PENDING',
  'GLOBAL_BLACKLIST',
  'INCOMING_BLACKLIST',
  'INCOMING_WHITELIST',
  'OUTGOING_BLACKLIST',
  'OUTGOING_WHITELIST'
]);

export const ABIS = Object.freeze({
  erc20: parseAbi([
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function decimals() view returns (uint8)',
    'function totalSupply() view returns (uint256)',
    'function balanceOf(address owner) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
    'function transfer(address to, uint256 amount) returns (bool)'
  ]),
  entryPoint: parseAbi([
    'function getNonce(address sender, uint192 key) view returns (uint256)',
    'function balanceOf(address account) view returns (uint256)'
  ]),
  accountFactory: parseAbi([
    'function getAddress(address owner, bytes32[2] publicKey, uint256 salt) view returns (address)',
    'function createAccount(address owner, bytes32[2] publicKey, uint256 salt) returns (address)',
    'function isDeployedByFactory(address account) view returns (bool)'
  ]),
  account: parseAbi([
    'function execute(address dest, uint256 value, bytes func)',
    'function executeBatch(address[] dest, uint256[] value, bytes[] func)',
    'function owner() view returns (address)'
  ]),
  bulkBalanceReader: parseAbi([
    'function readBalances(address owner, address[] tokens) view returns (uint256[] balances)'
  ]),
  transferGate: parseAbi([
    'struct ApprovalResult { uint8 reject; address tokenAddress; uint256 tokenAmount; address tokenFrom; address tokenRecipient; }',
    'function checkApproval(address target, uint256 value, bytes data) view returns (ApprovalResult result)',
    'function globalBlacklist(address account) view returns (bool)'
  ]),
  paymaster: parseAbi([
    'function quoter() view returns (address)',
    'function wcent() view returns (address)',
    'function usdcToken() view returns (address)',
    'function usdcPoolFee() view returns (uint24)',
    'function minPaymentUsdc() view returns (uint256)',
    'function overheadGas() view returns (uint256)',
    'function requiredPaymentUsdc(uint256 billableGas) view returns (uint256)',
    'function allowedPaymentToken(address token) view returns (bool)',
    'function maxVerificationGas() view returns (uint256)',
    'function getDeposit() view returns (uint256)'
  ]),
  agentRegistry: parseAbi([
    'function link(address parent,address agent,uint256 parentDeadline,bytes parentSig,uint256 agentDeadline,bytes agentSig)',
    'function unlink()',
    'function unlinkAgent(address agent)',
    'function invalidateNonce()',
    'function parentOf(address agent) view returns (address)',
    'function agentsOf(address parent) view returns (address[])',
    'function agentCount(address parent) view returns (uint256)',
    'function maxAgentsPerParent() view returns (uint256)',
    'function isIncentivAccount(address account) view returns (bool)',
    'function isAccountFactory(address factory) view returns (bool)',
    'function parentLinkDigest(address parent,address agent,uint256 deadline) view returns (bytes32)',
    'function agentLinkDigest(address parent,address agent,uint256 deadline) view returns (bytes32)',
    'function nonces(address account) view returns (uint256)',
    'function eip712Domain() view returns (bytes1 fields,string name,string version,uint256 chainId,address verifyingContract,bytes32 salt,uint256[] extensions)',
    'event AgentLinked(address indexed parent,address indexed agent)',
    'event AgentUnlinked(address indexed parent,address indexed agent,address indexed by)',
    'event NonceInvalidated(address indexed account,uint256 nonce)'
  ]),
  quoter: parseAbi([
    'struct QuoteExactInputSingleParams { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }',
    'struct QuoteExactOutputSingleParams { address tokenIn; address tokenOut; uint256 amount; uint24 fee; uint160 sqrtPriceLimitX96; }',
    'function factory() view returns (address)',
    'function quoteExactInputSingle(QuoteExactInputSingleParams params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
    'function quoteExactOutputSingle(QuoteExactOutputSingleParams params) returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
    'function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)'
  ]),
  swapRouter: parseAbi([
    'struct ExactInputSingleParams { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }',
    'function exactInputSingle(ExactInputSingleParams params) payable returns (uint256 amountOut)',
    'function unwrapWETH9(uint256 amountMinimum, address recipient) payable',
    'function multicall(bytes[] data) payable returns (bytes[])'
  ]),
  dexFactory: parseAbi([
    'function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)'
  ]),
  dexPool: parseAbi([
    'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
    'function liquidity() view returns (uint128)',
    'function token0() view returns (address)',
    'function token1() view returns (address)',
    'function fee() view returns (uint24)'
  ]),
  positionManager: parseAbi([
    'function ownerOf(uint256 tokenId) view returns (address)',
    'function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)'
  ]),
  wcent: parseAbi([
    'function deposit() payable',
    'function withdraw(uint256 amount)'
  ]),
  stakingRewards: parseAbi([
    'function BPS() view returns (uint256)',
    'function FLEXIBLE_APR_BPS() view returns (uint256)',
    'function FLEXIBLE_EXIT_COOLDOWN() view returns (uint256)',
    'function FLEXIBLE_MAX_BONUS_BPS() view returns (uint256)',
    'function FLEXIBLE_TERM() view returns (uint256)',
    'function SIX_MONTHS() view returns (uint256)',
    'function SIX_MONTH_BONUS_BPS() view returns (uint256)',
    'function TWELVE_MONTHS() view returns (uint256)',
    'function TWELVE_MONTH_BONUS_BPS() view returns (uint256)',
    'function bonusFor(uint256 amount, uint8 plan) pure returns (uint256)',
    'function scheduleFor(uint256 depositTime, uint8 plan) pure returns (uint256 unlockTime, uint256 vestingStart, uint256 vestingEnd)',
    'function bonusReserveAvailable() view returns (uint256)',
    'function paused() view returns (bool)',
    'function router() view returns (address)',
    'function owner() view returns (address)',
    'function positionCount(address account) view returns (uint256)',
    'function positionStatus(address account, uint256 positionId) view returns (uint256 principal, uint8 plan, uint256 depositedAt, uint256 unlockTime, uint256 released, uint256 claimable)',
    'function isPrincipalClaimable(address account, uint256 positionId) view returns (bool)',
    'function principalUnlockTime(address account, uint256 positionId) view returns (uint256)',
    'function claimableBonus(address account, uint256 positionId) view returns (uint256)',
    'function previewFlexibleExit(address account, uint256 positionId) view returns (uint256 penalty, uint256 returnedAmount)',
    'function stake(uint256 amount, uint8 plan)',
    'function claimBonus(uint256 positionId)',
    'function claimBonusNative(uint256 positionId)',
    'function requestFlexibleExit(uint256 positionId)',
    'function restake(uint256 positionId, uint8 plan)'
  ]),
  stakingRouter: parseAbi([
    'function core() view returns (address)',
    'function wcent() view returns (address)',
    'function wrap() payable',
    'function unwrap(uint256 amount)'
  ]),
  feeDistributor: parseAbi([
    'function currentRoot() view returns (bytes32)',
    'function getLatestMerkleRoot() view returns (bytes32)',
    'function lastBlockNumber() view returns (uint256)',
    'function paused() view returns (bool)',
    'function owner() view returns (address)',
    'function claimed(address account) view returns (uint256)'
  ]),
  contractRegistry: parseAbi([
    'function getContract(uint8 incentivContract) view returns (address)'
  ]),
  hyperlaneRouter: parseAbi([
    'function wrappedToken() view returns (address)',
    'function routers(uint32 domain) view returns (bytes32)',
    'function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) view returns ((address token, uint256 amount)[])',
    'function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) payable returns (bytes32)'
  ]),
  hyperlaneMailbox: parseAbi([
    'function localDomain() view returns (uint32)',
    'function nonce() view returns (uint32)'
  ]),
  redstone: parseAbi([
    'function decimals() view returns (uint8)',
    'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
    'error StaleValue(bytes32 feedId, uint256 dataTs, uint256 blockTs, uint256 value)'
  ])
});
