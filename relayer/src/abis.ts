export const MOCK_IDRX_ABI = [
  {
    type: 'function',
    name: 'name',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  },
  {
    type: 'function',
    name: 'mint',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'simulateQRISSettlement',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'qrisReferenceId', type: 'bytes32' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'transferFrom',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'nonces',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'permit',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'v', type: 'uint8' },
      { name: 'r', type: 'bytes32' },
      { name: 's', type: 'bytes32' },
    ],
    outputs: [],
  },
] as const;

export const IDRX_SAVINGS_VAULT_ABI = [
  {
    type: 'function',
    name: 'STRATEGIST_ROLE',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'bytes32' }],
  },
  {
    type: 'function',
    name: 'hasRole',
    stateMutability: 'view',
    inputs: [
      { name: 'role', type: 'bytes32' },
      { name: 'account', type: 'address' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'totalSupply',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'totalAssets',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'totalYieldDistributed',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'distributeYield',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'amount', type: 'uint256' }],
    outputs: [],
  },
] as const;

export const MERCHANT_ACCOUNT_7702_ABI = [
  {
    type: 'function',
    name: 'activeCreditLine',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'activeSwapRouter',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'activateSelfService',
    stateMutability: 'nonpayable',
    inputs: [],
    outputs: [],
  },
  {
    type: 'function',
    name: 'initializeWithSig',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'owner_', type: 'address' },
      { name: 'relayer_', type: 'address' },
      { name: 'expiry_', type: 'uint64' },
      { name: 'deadline', type: 'uint256' },
      { name: 'merchantSignature', type: 'bytes' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'settleIncomingIDRX',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amount', type: 'uint256' },
      { name: 'qrisReferenceId', type: 'bytes32' },
    ],
    outputs: [
      {
        name: 'outcome',
        type: 'tuple',
        components: [
          { name: 'repaidAmount', type: 'uint256' },
          { name: 'taxAmount', type: 'uint256' },
          { name: 'savingsAmount', type: 'uint256' },
          { name: 'sweptToVaultAmount', type: 'uint256' },
          { name: 'operationalAmount', type: 'uint256' },
          { name: 'sharesMinted', type: 'uint256' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'executeAutoSplit',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'amount', type: 'uint256' }],
    outputs: [
      { name: 'taxAmount', type: 'uint256' },
      { name: 'savingsAmount', type: 'uint256' },
      { name: 'operationalAmount', type: 'uint256' },
      { name: 'sharesMinted', type: 'uint256' },
    ],
  },
  {
    type: 'function',
    name: 'executeSplitSettlement',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'amount', type: 'uint256' }],
    outputs: [
      {
        name: 'outcome',
        type: 'tuple',
        components: [
          { name: 'repaidAmount', type: 'uint256' },
          { name: 'taxAmount', type: 'uint256' },
          { name: 'savingsAmount', type: 'uint256' },
          { name: 'sweptToVaultAmount', type: 'uint256' },
          { name: 'operationalAmount', type: 'uint256' },
          { name: 'sharesMinted', type: 'uint256' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'initializeAndAutoSplitWithSig',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amount', type: 'uint256' },
      { name: 'relayer_', type: 'address' },
      { name: 'expiry_', type: 'uint64' },
      { name: 'deadline', type: 'uint256' },
      { name: 'merchantSignature', type: 'bytes' },
    ],
    outputs: [
      { name: 'taxAmount', type: 'uint256' },
      { name: 'savingsAmount', type: 'uint256' },
      { name: 'operationalAmount', type: 'uint256' },
      { name: 'sharesMinted', type: 'uint256' },
    ],
  },
  {
    type: 'function',
    name: 'initializeAndSplitSettlementWithSig',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amount', type: 'uint256' },
      { name: 'relayer_', type: 'address' },
      { name: 'expiry_', type: 'uint64' },
      { name: 'deadline', type: 'uint256' },
      { name: 'merchantSignature', type: 'bytes' },
    ],
    outputs: [
      {
        name: 'outcome',
        type: 'tuple',
        components: [
          { name: 'repaidAmount', type: 'uint256' },
          { name: 'taxAmount', type: 'uint256' },
          { name: 'savingsAmount', type: 'uint256' },
          { name: 'sweptToVaultAmount', type: 'uint256' },
          { name: 'operationalAmount', type: 'uint256' },
          { name: 'sharesMinted', type: 'uint256' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'configureSweep',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'opexCapIDR_', type: 'uint256' },
      { name: 'autoSweepEnabled_', type: 'bool' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'configureSweepWithSig',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'opexCapIDR_', type: 'uint256' },
      { name: 'autoSweepEnabled_', type: 'bool' },
      { name: 'deadline', type: 'uint256' },
      { name: 'merchantSignature', type: 'bytes' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'getSweepConfig',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'opexCapIDR', type: 'uint256' },
      { name: 'autoSweepEnabled', type: 'bool' },
      { name: 'totalSweptToVaultIDR', type: 'uint256' },
      { name: 'totalLoanRepaidIDR', type: 'uint256' },
    ],
  },
  {
    type: 'function',
    name: 'getCreditProfile',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [
      {
        name: 'profile',
        type: 'tuple',
        components: [
          { name: 'totalVolumeIDR', type: 'uint256' },
          { name: 'settlementCount', type: 'uint256' },
          { name: 'totalTaxPaidIDR', type: 'uint256' },
          { name: 'taxComplianceBps', type: 'uint256' },
          { name: 'creditScore', type: 'uint16' },
          { name: 'maxCreditLimitIDR', type: 'uint256' },
          { name: 'eligible', type: 'bool' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'withdrawOperational',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'owner',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'getRelayerConfig',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'relayer', type: 'address' },
      { name: 'expiry', type: 'uint64' },
      { name: 'initialized', type: 'bool' },
    ],
  },
  {
    type: 'function',
    name: 'getAccountingStats',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'grossProcessed', type: 'uint256' },
      { name: 'taxEscrowed', type: 'uint256' },
      { name: 'savingsDeposited', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
    ],
  },
  {
    type: 'event',
    name: 'AutoSplitExecuted',
    anonymous: false,
    inputs: [
      { name: 'merchantEOA', type: 'address', indexed: true },
      { name: 'executor', type: 'address', indexed: true },
      { name: 'grossAmount', type: 'uint256', indexed: false },
      { name: 'taxAmount', type: 'uint256', indexed: false },
      { name: 'savingsAmount', type: 'uint256', indexed: false },
      { name: 'operationalRetained', type: 'uint256', indexed: false },
      { name: 'vaultSharesMinted', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'SplitSettlementExecuted',
    anonymous: false,
    inputs: [
      { name: 'merchantEOA', type: 'address', indexed: true },
      { name: 'executor', type: 'address', indexed: true },
      { name: 'grossAmount', type: 'uint256', indexed: false },
      { name: 'repaidAmount', type: 'uint256', indexed: false },
      { name: 'taxAmount', type: 'uint256', indexed: false },
      { name: 'baseSavingsAmount', type: 'uint256', indexed: false },
      { name: 'sweptToVaultAmount', type: 'uint256', indexed: false },
      { name: 'operationalRetained', type: 'uint256', indexed: false },
      { name: 'vaultSharesMinted', type: 'uint256', indexed: false },
    ],
  },
] as const;

export const MERCHANT_CREDIT_LINE_ABI = [
  {
    type: 'function',
    name: 'drawCredit',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'amountIDR', type: 'uint256' },
    ],
    outputs: [{ name: 'newActiveDebt', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'activeDebtIDR',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'getMerchantLoanSummary',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [
      { name: 'debtIDR', type: 'uint256' },
      { name: 'creditLimitIDR', type: 'uint256' },
      { name: 'availableBorrowIDR', type: 'uint256' },
      { name: 'creditScore', type: 'uint16' },
      { name: 'eligible', type: 'bool' },
      { name: 'cycleOriginDebtIDR', type: 'uint256' },
      { name: 'cycleRepaidIDR', type: 'uint256' },
      { name: 'poolLiquidityIDR', type: 'uint256' },
    ],
  },
] as const;

export const SESSION_AUTHORIZATION_TYPES = {
  SessionKeyAuthorization: [
    { name: 'merchantEOA', type: 'address' },
    { name: 'relayer', type: 'address' },
    { name: 'expiry', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const SWEEP_CONFIGURATION_TYPES = {
  SweepConfiguration: [
    { name: 'merchantEOA', type: 'address' },
    { name: 'opexCapIDR', type: 'uint256' },
    { name: 'autoSweepEnabled', type: 'bool' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const ERC20_PERMIT_TYPES = {
  Permit: [
    { name: 'owner', type: 'address' },
    { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const MERCHANT_ONBOARDING_TYPES = {
  MerchantOnboarding: [
    { name: 'merchantEOA', type: 'address' },
    { name: 'owner', type: 'address' },
    { name: 'relayer', type: 'address' },
    { name: 'expiry', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const MOCK_USDC_ABI = [
  {
    type: 'function',
    name: 'name',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  },
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint8' }],
  },
  {
    type: 'function',
    name: 'mint',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'faucet',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'nonces',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'permit',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'v', type: 'uint8' },
      { name: 'r', type: 'bytes32' },
      { name: 's', type: 'bytes32' },
    ],
    outputs: [],
  },
] as const;

export const KORA_SWAP_ROUTER_ABI = [
  {
    type: 'function',
    name: 'USDC',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'IDRX',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'MERCHANT_ACCOUNT_IMPL',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'exchangeRateIdrxPerUsdc',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'availableIdrxReserve',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'quoteUsdcToIdrx',
    stateMutability: 'view',
    inputs: [{ name: 'usdcAmountIn', type: 'uint256' }],
    outputs: [{ name: 'idrxOut', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'quoteIdrxToUsdcExactOut',
    stateMutability: 'view',
    inputs: [{ name: 'targetIdrxOut', type: 'uint256' }],
    outputs: [{ name: 'usdcAmountRequired', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'supplyIdrxLiquidity',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'amountIdrx', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'swapUsdcAndSettle',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'usdcAmountIn', type: 'uint256' },
      { name: 'minIdrxOut', type: 'uint256' },
      { name: 'qrisReferenceId', type: 'bytes32' },
    ],
    outputs: [
      { name: 'idrxOut', type: 'uint256' },
      {
        name: 'outcome',
        type: 'tuple',
        components: [
          { name: 'repaidAmount', type: 'uint256' },
          { name: 'taxAmount', type: 'uint256' },
          { name: 'savingsAmount', type: 'uint256' },
          { name: 'sweptToVaultAmount', type: 'uint256' },
          { name: 'operationalAmount', type: 'uint256' },
          { name: 'sharesMinted', type: 'uint256' },
        ],
      },
    ],
  },
  {
    type: 'event',
    name: 'CrossCurrencyQRISSettled',
    anonymous: false,
    inputs: [
      { name: 'merchant', type: 'address', indexed: true },
      { name: 'payer', type: 'address', indexed: true },
      { name: 'qrisReferenceId', type: 'bytes32', indexed: true },
      { name: 'usdcAmountIn', type: 'uint256', indexed: false },
      { name: 'idrxAmountOut', type: 'uint256', indexed: false },
      { name: 'exchangeRateUsed', type: 'uint256', indexed: false },
      { name: 'repaidAmount', type: 'uint256', indexed: false },
      { name: 'taxAmount', type: 'uint256', indexed: false },
      { name: 'totalSavingsAmount', type: 'uint256', indexed: false },
      { name: 'operationalAmount', type: 'uint256', indexed: false },
    ],
  },
] as const;
