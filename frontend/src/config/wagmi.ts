import { createConfig, http } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { injected } from 'wagmi/connectors';
import { isAddress, type Address } from 'viem';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;

function parseEnvAddress(value: string | undefined): Address {
  if (value && isAddress(value)) return value;
  return ZERO_ADDRESS;
}

export const ENV = {
  relayerApiUrl: (import.meta.env.VITE_RELAYER_API_URL as string | undefined) || 'http://localhost:4000',
  rpcUrl: (import.meta.env.VITE_BASE_SEPOLIA_RPC_URL as string | undefined) || 'https://sepolia.base.org',
  demoMerchantAddress: parseEnvAddress(import.meta.env.VITE_DEMO_MERCHANT_ADDRESS as string | undefined),
  estimatedApyPercent: Number(import.meta.env.VITE_ESTIMATED_APY_PERCENT ?? 6.25),
  explorerBaseUrl: 'https://sepolia.basescan.org',
  contracts: {
    mockIdrx: parseEnvAddress(import.meta.env.VITE_MOCK_IDRX_ADDRESS as string | undefined),
    taxEscrowVault: parseEnvAddress(import.meta.env.VITE_TAX_ESCROW_VAULT_ADDRESS as string | undefined),
    idrxSavingsVault: parseEnvAddress(import.meta.env.VITE_IDRX_SAVINGS_VAULT_ADDRESS as string | undefined),
    merchantAccount7702: parseEnvAddress(import.meta.env.VITE_MERCHANT_ACCOUNT_7702_ADDRESS as string | undefined),
    merchantCreditLine: parseEnvAddress(import.meta.env.VITE_MERCHANT_CREDIT_LINE_ADDRESS as string | undefined),
    mockUsdc: parseEnvAddress(import.meta.env.VITE_MOCK_USDC_ADDRESS as string | undefined),
    koraSwapRouter: parseEnvAddress(import.meta.env.VITE_KORA_SWAP_ROUTER_ADDRESS as string | undefined),
  },
} as const;

export const wagmiConfig = createConfig({
  chains: [baseSepolia],
  connectors: [injected()],
  transports: {
    [baseSepolia.id]: http(ENV.rpcUrl),
  },
});

export function isConfiguredAddress(address: Address | undefined | null): address is Address {
  return Boolean(address && address.toLowerCase() !== ZERO_ADDRESS);
}

export function getBaseScanTxUrl(txHash: string): string {
  return `${ENV.explorerBaseUrl}/tx/${txHash}`;
}

export function getBaseScanAddressUrl(address: string): string {
  return `${ENV.explorerBaseUrl}/address/${address}`;
}
