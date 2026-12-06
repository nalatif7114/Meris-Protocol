export const MOCK_IDRX_ABI = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint8' }],
  },
] as const;

export const IDRX_SAVINGS_VAULT_ABI = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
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
    name: 'convertToAssets',
    stateMutability: 'view',
    inputs: [{ name: 'shares', type: 'uint256' }],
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
    name: 'withdraw',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'assets', type: 'uint256' },
      { name: 'receiver', type: 'address' },
      { name: 'owner', type: 'address' },
    ],
    outputs: [{ name: 'shares', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'redeem',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'shares', type: 'uint256' },
      { name: 'receiver', type: 'address' },
      { name: 'owner', type: 'address' },
    ],
    outputs: [{ name: 'assets', type: 'uint256' }],
  },
] as const;

export const TAX_ESCROW_VAULT_ABI = [
  {
    type: 'function',
    name: 'merchantLockedBalance',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'claimableTaxBalance',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'merchantCycleCount',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'nextUnsettledCycle',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'resolveSettlementRecipient',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'taxCycles',
    stateMutability: 'view',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'cycleId', type: 'uint256' },
    ],
    outputs: [
      { name: 'amount', type: 'uint256' },
      { name: 'startTimestamp', type: 'uint64' },
      { name: 'unlockTimestamp', type: 'uint64' },
      { name: 'settled', type: 'bool' },
    ],
  },
  {
    type: 'function',
    name: 'settleTax',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'cycleId', type: 'uint256' },
    ],
    outputs: [{ name: 'settledAmount', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'settleAllMaturedTax',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'merchant', type: 'address' },
      { name: 'maxCycles', type: 'uint256' },
    ],
    outputs: [{ name: 'totalPayout', type: 'uint256' }],
  },
] as const;

export const AUTO_SPLIT_EXECUTED_EVENT = {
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
} as const;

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
  AUTO_SPLIT_EXECUTED_EVENT,
] as const;

export const MERCHANT_CREDIT_LINE_ABI = [
  {
    type: 'function',
    name: 'activeDebtIDR',
    stateMutability: 'view',
    inputs: [{ name: 'merchant', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'FLAT_FEE_BPS',
    stateMutability: 'view',
    inputs: [],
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
