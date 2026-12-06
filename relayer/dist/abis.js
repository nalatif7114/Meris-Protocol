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
];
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
];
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
];
export const SESSION_AUTHORIZATION_TYPES = {
    SessionKeyAuthorization: [
        { name: 'merchantEOA', type: 'address' },
        { name: 'relayer', type: 'address' },
        { name: 'expiry', type: 'uint64' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
    ],
};
export const ERC20_PERMIT_TYPES = {
    Permit: [
        { name: 'owner', type: 'address' },
        { name: 'spender', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
    ],
};
