import 'dotenv/config';
import { isAddress, zeroAddress, type Address, type Hex } from 'viem';

function requireAddress(envName: string): Address {
  const value = process.env[envName];
  if (!value || !isAddress(value)) {
    throw new Error(`[Config] Invalid or missing address in env: ${envName}`);
  }
  return value;
}

function optionalAddress(envName: string): Address | undefined {
  const value = process.env[envName];
  if (!value || !isAddress(value) || value.toLowerCase() === zeroAddress) {
    return undefined;
  }
  return value;
}

function requirePrivateKey(envName: string): Hex {
  const value = process.env[envName];
  if (!value || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`[Config] Invalid or missing 32-byte hex private key in env: ${envName}`);
  }
  return value as Hex;
}

function optionalPrivateKey(envName: string): Hex | undefined {
  const value = process.env[envName];
  if (!value || /^0x0{64}$/.test(value)) return undefined;
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`[Config] Malformed hex private key in env: ${envName}`);
  }
  return value as Hex;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  rpcUrl: process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org',
  relayerPrivateKey: requirePrivateKey('RELAYER_PRIVATE_KEY'),
  demoMerchantPrivateKey: optionalPrivateKey('DEMO_MERCHANT_PRIVATE_KEY'),
  contracts: {
    mockIdrx: requireAddress('MOCK_IDRX_ADDRESS'),
    taxEscrowVault: requireAddress('TAX_ESCROW_VAULT_ADDRESS'),
    idrxSavingsVault: requireAddress('IDRX_SAVINGS_VAULT_ADDRESS'),
    merchantAccount7702: requireAddress('MERCHANT_ACCOUNT_7702_ADDRESS'),
    merchantCreditLine: optionalAddress('MERCHANT_CREDIT_LINE_ADDRESS'),
    mockUsdc: optionalAddress('MOCK_USDC_ADDRESS'),
    koraSwapRouter: optionalAddress('KORA_SWAP_ROUTER_ADDRESS'),
  },
  explorerBaseUrl: 'https://sepolia.basescan.org',
} as const;
