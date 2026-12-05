import type { Address, Hex } from 'viem';

export interface SplitBreakdown {
  grossIDR: string;
  taxPPhIDR: string;
  operationalIDR: string;
  savingsYieldIDR: string;
  vaultSharesMinted: string;
  bps: {
    tax: number;
    operational: number;
    savings: number;
  };
}

export interface SplitTransactionItem {
  id: string;
  qrisReferenceId?: Hex;
  merchantAddress: Address;
  relayerAddress: Address;
  mintTxHash?: Hex;
  splitTxHash: Hex;
  txType: 'eip7702' | 'eip1559' | 'onchain';
  explorerUrls: {
    mintTx?: string;
    splitTx: string;
  };
  breakdown: SplitBreakdown;
  timestamp: string;
}

export interface RelayerSimulateResponse {
  success: boolean;
  message?: string;
  data?: SplitTransactionItem;
  error?: string;
}

export interface RelayerHealthResponse {
  status: string;
  network: string;
  chainId: number;
  relayerAddress: Address;
  relayerBalanceETH: string;
  demoMerchantAddress: Address | null;
}
