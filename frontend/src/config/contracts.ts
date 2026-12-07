import type { Address } from 'viem';
import { ENV, getBaseScanAddressUrl, isConfiguredAddress } from './wagmi';

/**
 * Verified EIP-55 checksummed addresses deployed on Base Sepolia (Chain ID: 84532)
 * Source: broadcast/DeployBaseSepolia.s.sol/84532/run-latest.json
 */
export const VERIFIED_BASE_SEPOLIA_DEFAULTS = {
  mockIdrx: '0xDB42d9b0e3F17e14D7a39945FE672FC7E1c6Bdad' as Address,
  taxEscrowVault: '0x27789A2f6eC79dd69E3c8D53C2466E14BFfdCC93' as Address,
  idrxSavingsVault: '0xB6C43d664560206011Eaaddf49d351Fd49e6A0dA' as Address,
  merchantAccount7702: '0x527336E72F31840Af45ab3bddfD7d3958Bf5758F' as Address,
} as const;

export interface VerifiedContractItem {
  id: string;
  name: string;
  standard: string;
  role: string;
  address: Address | null;
  explorerUrl: string | null;
}

export function getResolvedContracts(
  dynamicCreditLine?: Address | null,
  dynamicSwapRouter?: Address | null,
  dynamicMockUsdc?: Address | null
) {
  const mockIdrx = isConfiguredAddress(ENV.contracts.mockIdrx)
    ? ENV.contracts.mockIdrx
    : VERIFIED_BASE_SEPOLIA_DEFAULTS.mockIdrx;

  const taxEscrowVault = isConfiguredAddress(ENV.contracts.taxEscrowVault)
    ? ENV.contracts.taxEscrowVault
    : VERIFIED_BASE_SEPOLIA_DEFAULTS.taxEscrowVault;

  const idrxSavingsVault = isConfiguredAddress(ENV.contracts.idrxSavingsVault)
    ? ENV.contracts.idrxSavingsVault
    : VERIFIED_BASE_SEPOLIA_DEFAULTS.idrxSavingsVault;

  const merchantAccount7702 = isConfiguredAddress(ENV.contracts.merchantAccount7702)
    ? ENV.contracts.merchantAccount7702
    : VERIFIED_BASE_SEPOLIA_DEFAULTS.merchantAccount7702;

  const merchantCreditLine = isConfiguredAddress(ENV.contracts.merchantCreditLine)
    ? ENV.contracts.merchantCreditLine
    : isConfiguredAddress(dynamicCreditLine)
      ? dynamicCreditLine
      : null;

  const koraSwapRouter = isConfiguredAddress(ENV.contracts.koraSwapRouter)
    ? ENV.contracts.koraSwapRouter
    : isConfiguredAddress(dynamicSwapRouter)
      ? dynamicSwapRouter
      : null;

  const mockUsdc = isConfiguredAddress(ENV.contracts.mockUsdc)
    ? ENV.contracts.mockUsdc
    : isConfiguredAddress(dynamicMockUsdc)
      ? dynamicMockUsdc
      : null;

  return {
    mockIdrx,
    taxEscrowVault,
    idrxSavingsVault,
    merchantAccount7702,
    merchantCreditLine,
    koraSwapRouter,
    mockUsdc,
  };
}

export function getVerifiedContractRegistry(
  dynamicCreditLine?: Address | null,
  dynamicSwapRouter?: Address | null,
  dynamicMockUsdc?: Address | null
): VerifiedContractItem[] {
  const resolved = getResolvedContracts(dynamicCreditLine, dynamicSwapRouter, dynamicMockUsdc);

  const items: VerifiedContractItem[] = [
    {
      id: 'merchant-7702',
      name: 'MerchantAccount7702',
      standard: 'EIP-7702 · ERC-7201 · EIP-1153',
      role: 'Singleton delegasi EOA self-service, split atomik 3 kantong, OpEx Auto-Sweep & Credit Telemetry',
      address: resolved.merchantAccount7702,
      explorerUrl: getBaseScanAddressUrl(resolved.merchantAccount7702),
    },
    {
      id: 'savings-vault',
      name: 'IDRXSavingsVault (sIDRX)',
      standard: 'ERC-4626 · Offset 10^3',
      role: 'Brankas tabungan berbunga 79,5% dengan distribusi imbal hasil on-chain',
      address: resolved.idrxSavingsVault,
      explorerUrl: getBaseScanAddressUrl(resolved.idrxSavingsVault),
    },
    {
      id: 'tax-escrow',
      name: 'TaxEscrowVault',
      standard: 'Rolling 30-Day Cycle',
      role: 'Escrow otomatis PPh Final UMKM 0,5% (PP 55/2022) anti lock-reset',
      address: resolved.taxEscrowVault,
      explorerUrl: getBaseScanAddressUrl(resolved.taxEscrowVault),
    },
    {
      id: 'mock-idrx',
      name: 'MockIDRX',
      standard: 'ERC-20 · EIP-2612 Permit',
      role: 'Stablecoin Rupiah 18 desimal untuk settlement QRIS & belanja operasional gasless',
      address: resolved.mockIdrx,
      explorerUrl: getBaseScanAddressUrl(resolved.mockIdrx),
    },
  ];

  if (resolved.merchantCreditLine) {
    items.push({
      id: 'credit-line',
      name: 'MerchantCreditLine',
      standard: 'Cash-Flow Underwriting',
      role: 'Pool modal kerja tanpa agunan fisik dengan cicilan otomatis 15% per QRIS',
      address: resolved.merchantCreditLine,
      explorerUrl: getBaseScanAddressUrl(resolved.merchantCreditLine),
    });
  }

  if (resolved.koraSwapRouter) {
    items.push({
      id: 'swap-router',
      name: 'KoraSwapRouter',
      standard: 'Atomic FX · EIP-1153',
      role: 'Router konversi deterministik USDC -> IDRX + settlement langsung ke brankas EIP-7702',
      address: resolved.koraSwapRouter,
      explorerUrl: getBaseScanAddressUrl(resolved.koraSwapRouter),
    });
  }

  if (resolved.mockUsdc) {
    items.push({
      id: 'mock-usdc',
      name: 'MockUSDC',
      standard: 'ERC-20 (6 Dec) · EIP-2612',
      role: 'Stablecoin USD 6 desimal untuk simulasi pembayaran QRIS turis internasional',
      address: resolved.mockUsdc,
      explorerUrl: getBaseScanAddressUrl(resolved.mockUsdc),
    });
  }

  return items;
}
