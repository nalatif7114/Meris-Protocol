import type { Address, Hex } from 'viem';

export interface SplitBreakdown {
  grossIDR: string;
  repaidAmountIDR?: string;
  taxPPhIDR: string;
  operationalIDR: string;
  savingsYieldIDR: string;
  baseSavingsIDR?: string;
  sweptToVaultIDR?: string;
  vaultSharesMinted: string;
  bps: {
    tax: number;
    operational: number;
    savings: number;
    autoRepay?: number;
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
  supportsStage5?: boolean;
  contracts?: {
    merchantCreditLine?: Address | null;
  };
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

export interface SweepConfigData {
  txHash: Hex;
  merchantAddress: Address;
  opexCapIDR: string;
  autoSweepEnabled: boolean;
  gasSponsoredBy: Address;
  explorerUrl: string;
  timestamp: string;
}

export interface ConfigureSweepResponse {
  success: boolean;
  message?: string;
  data?: SweepConfigData;
  error?: string;
}

export interface CreditDrawData {
  txHash: Hex;
  creditLineAddress: Address;
  merchantAddress: Address;
  principalDrawnIDR: string;
  activeDebtAfterIDR: string;
  maxCreditLimitIDR: string;
  creditScore: number;
  liquidBalanceAfterIDR: string;
  gasSponsoredBy: Address;
  explorerUrl: string;
  timestamp: string;
}

export interface DrawCreditResponse {
  success: boolean;
  message?: string;
  data?: CreditDrawData;
  error?: string;
}
