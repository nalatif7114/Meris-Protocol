export const MOCK_IDRX_ABI = [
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
] as const;

export const MERCHANT_ACCOUNT_7702_ABI = [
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
