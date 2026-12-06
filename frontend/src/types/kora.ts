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

export interface YieldSimulationData {
  txHash: Hex;
  method: 'distributeYield' | 'directMintDonation';
  yieldAmountIDR: string;
  totalAssetsBeforeIDR: string;
  totalAssetsAfterIDR: string;
  totalYieldDistributedIDR: string;
  gasSponsoredBy: Address;
  explorerUrl: string;
  timestamp: string;
}

export interface SimulateYieldResponse {
  success: boolean;
  message?: string;
  data?: YieldSimulationData;
  error?: string;
}

export interface OperationalWithdrawalData {
  txHash: Hex;
  permitTxHash?: Hex;
  merchantAddress: Address;
  toAddress: Address;
  amountIDR: string;
  remainingOperationalIDR: string;
  executionMode: 'eip2612-gasless-permit' | 'owner-withdraw-operational' | 'preapproved-transferFrom';
  gasSponsoredBy: Address;
  explorerUrl: string;
  permitExplorerUrl?: string;
  timestamp: string;
}

export interface WithdrawOperationalResponse {
  success: boolean;
  message?: string;
  data?: OperationalWithdrawalData;
  error?: string;
}
