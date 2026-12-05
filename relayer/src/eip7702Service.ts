import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeFunctionData,
  formatUnits,
  http,
  keccak256,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import {
  MERCHANT_ACCOUNT_7702_ABI,
  MOCK_IDRX_ABI,
  SESSION_AUTHORIZATION_TYPES,
} from './abis.js';
import { config } from './config.js';

export interface SplitBreakdown {
  grossIDR: string;
  taxPPhIDR: string;
  operationalIDR: string;
  savingsYieldIDR: string;
  vaultSharesMinted: string;
  bps: {
    tax: 50;
    operational: 2000;
    savings: 7950;
  };
}

export interface QrisSimulationRecord {
  id: string;
  qrisReferenceId: Hex;
  merchantAddress: Address;
  relayerAddress: Address;
  mintTxHash: Hex;
  splitTxHash: Hex;
  txType: 'eip7702' | 'eip1559';
  explorerUrls: {
    mintTx: string;
    splitTx: string;
  };
  breakdown: SplitBreakdown;
  timestamp: string;
}

const BPS_DENOMINATOR = 10_000n;
const TAX_BPS = 50n;
const SAVINGS_BPS = 7_950n;

export const relayerAccount: PrivateKeyAccount = privateKeyToAccount(config.relayerPrivateKey);
export const demoMerchantAccount: PrivateKeyAccount | undefined = config.demoMerchantPrivateKey
  ? privateKeyToAccount(config.demoMerchantPrivateKey)
  : undefined;

export const publicClient = createPublicClient({
  chain: baseSepolia,
  transport: http(config.rpcUrl),
});

export const relayerWalletClient = createWalletClient({
  account: relayerAccount,
  chain: baseSepolia,
  transport: http(config.rpcUrl),
});

// In-memory store untuk log demo cepat (didukung juga oleh pembacaan event on-chain di frontend)
const simulationHistory: QrisSimulationRecord[] = [];

// Mutex sederhana agar nonce transaksi Relayer tidak bertabrakan saat klik cepat berturut-turut
let relayerQueue: Promise<unknown> = Promise.resolve();

function enqueueRelayerJob<T>(job: () => Promise<T>): Promise<T> {
  const next = relayerQueue.then(job, job);
  relayerQueue = next.catch(() => undefined);
  return next;
}

function getExpected7702Designator(implementation: Address): string {
  return `0xef0100${implementation.slice(2).toLowerCase()}`;
}

export function getRecentSimulations(merchantAddress?: Address): QrisSimulationRecord[] {
  if (!merchantAddress) return simulationHistory.slice(0, 50);
  const target = merchantAddress.toLowerCase();
  return simulationHistory.filter((item) => item.merchantAddress.toLowerCase() === target).slice(0, 50);
}

/**
 * Menjalankan alur end-to-end gasless QRIS -> MockIDRX -> EIP-7702 AutoSplit:
 * 1. Mencetak `MockIDRX` ke EOA merchant (simulasi settlement acquirer QRIS).
 * 2. Mengirim transaksi dari akun Relayer (sponsor gas):
 *    - Jika EOA merchant belum terdelegasi / belum mengotorisasi Session Key Relayer dan cocok dengan
 *      `DEMO_MERCHANT_PRIVATE_KEY`, Relayer menandatangani delegasi EIP-7702 (`signAuthorization`)
 *      dan mengeksekusi `initializeAndAutoSplitWithSig` dalam 1 transaksi `type: 'eip7702'`.
 *    - Jika EOA merchant sudah terdelegasi & terinisialisasi, Relayer langsung mengeksekusi
 *      `executeAutoSplit(amountWei)` (tetap memakai `type: 'eip7702'` + `authorizationList` bila
 *      akun demo tersedia, atau eksekusi Session Key langsung bila dompet eksternal).
 */
export async function simulateQrisPaymentAndAutoSplit(params: {
  merchantAddress: Address;
  amountIDR: number | string;
}): Promise<QrisSimulationRecord> {
  return enqueueRelayerJob(async () => {
    const { merchantAddress, amountIDR } = params;
    const normalizedAmountStr = String(amountIDR).trim();
    const amountWei = parseUnits(normalizedAmountStr, 18);

    if (amountWei < 200n) {
      throw new Error('Nominal terlalu kecil; minimum 200 wei IDRX agar potongan PPh 0,5% >= 1 wei.');
    }

    const qrisRefString = `KORA-QRIS-${Date.now()}-${merchantAddress.slice(2, 8).toUpperCase()}`;
    const qrisReferenceId = keccak256(toHex(qrisRefString));

    // =========================================================================
    // STEP 1: Simulasi Settlement QRIS -> Mint MockIDRX ke EOA Merchant
    // =========================================================================
    const mintData = encodeFunctionData({
      abi: MOCK_IDRX_ABI,
      functionName: 'simulateQRISSettlement',
      args: [merchantAddress, amountWei, qrisReferenceId],
    });

    const mintTxHash = await relayerWalletClient.sendTransaction({
      to: config.contracts.mockIdrx,
      data: mintData,
    });

    const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintTxHash });
    if (mintReceipt.status !== 'success') {
      throw new Error(`Transaksi mint MockIDRX gagal (tx: ${mintTxHash})`);
    }

    // =========================================================================
    // STEP 2: Deteksi Status Delegasi EIP-7702 & Otorisasi Session Key Merchant
    // =========================================================================
    const currentCode = (await publicClient.getCode({ address: merchantAddress }))?.toLowerCase();
    const expectedCode = getExpected7702Designator(config.contracts.merchantAccount7702);
    const isDelegated = currentCode === expectedCode;

    let isRelayerAuthorized = false;
    let currentSigNonce = 0n;

    if (isDelegated) {
      try {
        const [authorizedRelayer, expiry, initialized] = await publicClient.readContract({
          address: merchantAddress,
          abi: MERCHANT_ACCOUNT_7702_ABI,
          functionName: 'getRelayerConfig',
        });

        const nowSec = BigInt(Math.floor(Date.now() / 1000));
        const notExpired = expiry === 0n || nowSec <= expiry;
        isRelayerAuthorized =
          initialized &&
          authorizedRelayer.toLowerCase() === relayerAccount.address.toLowerCase() &&
          notExpired;

        const [, , , sigNonce] = await publicClient.readContract({
          address: merchantAddress,
          abi: MERCHANT_ACCOUNT_7702_ABI,
          functionName: 'getAccountingStats',
        });
        currentSigNonce = sigNonce;
      } catch {
        isRelayerAuthorized = false;
      }
    }

    const isDemoMerchant =
      demoMerchantAccount !== undefined &&
      demoMerchantAccount.address.toLowerCase() === merchantAddress.toLowerCase();

    // =========================================================================
    // STEP 3: Eksekusi Auto-Split Tanpa Gas bagi Merchant via Relayer (EIP-7702)
    // =========================================================================
    let splitTxHash: Hex;
    let txType: 'eip7702' | 'eip1559';

    if (isDemoMerchant && demoMerchantAccount) {
      // Gunakan native viem EIP-7702 `signAuthorization` + `sendTransaction({ type: 'eip7702', authorizationList })`
      const authorization = await relayerWalletClient.signAuthorization({
        account: demoMerchantAccount,
        contractAddress: config.contracts.merchantAccount7702,
      });

      let callData: Hex;

      if (!isDelegated || !isRelayerAuthorized) {
        // Onboarding Gasless 1-Tx: Merchant menandatangani izin Session Key EIP-712 off-chain
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 600); // Berlaku 10 menit
        const merchantSignature = await demoMerchantAccount.signTypedData({
          domain: {
            name: 'KoraMerchantAccount7702',
            version: '1',
            chainId: baseSepolia.id,
            verifyingContract: merchantAddress,
          },
          types: SESSION_AUTHORIZATION_TYPES,
          primaryType: 'SessionKeyAuthorization',
          message: {
            merchantEOA: merchantAddress,
            relayer: relayerAccount.address,
            expiry: 0n,
            nonce: currentSigNonce,
            deadline,
          },
        });

        callData = encodeFunctionData({
          abi: MERCHANT_ACCOUNT_7702_ABI,
          functionName: 'initializeAndAutoSplitWithSig',
          args: [amountWei, relayerAccount.address, 0n, deadline, merchantSignature],
        });
      } else {
        callData = encodeFunctionData({
          abi: MERCHANT_ACCOUNT_7702_ABI,
          functionName: 'executeAutoSplit',
          args: [amountWei],
        });
      }

      splitTxHash = await relayerWalletClient.sendTransaction({
        type: 'eip7702',
        to: merchantAddress,
        data: callData,
        authorizationList: [authorization],
      });
      txType = 'eip7702';
    } else {
      // Mode Non-Kustodial Eksternal: EOA Merchant harus sudah terdelegasi & menunjuk Relayer ini
      if (!isDelegated || !isRelayerAuthorized) {
        throw new Error(
          `Merchant EOA (${merchantAddress}) belum mendelegasikan EIP-7702 ke MerchantAccount7702 ` +
            `atau belum mengotorisasi Relayer (${relayerAccount.address}). ` +
            `Gunakan DEMO_MERCHANT_PRIVATE_KEY di .env atau lakukan delegasi terlebih dahulu.`
        );
      }

      const callData = encodeFunctionData({
        abi: MERCHANT_ACCOUNT_7702_ABI,
        functionName: 'executeAutoSplit',
        args: [amountWei],
      });

      splitTxHash = await relayerWalletClient.sendTransaction({
        to: merchantAddress,
        data: callData,
      });
      txType = 'eip1559';
    }

    const splitReceipt = await publicClient.waitForTransactionReceipt({ hash: splitTxHash });
    if (splitReceipt.status !== 'success') {
      throw new Error(`Transaksi executeAutoSplit gagal on-chain (tx: ${splitTxHash})`);
    }

    // =========================================================================
    // STEP 4: Dekode Event On-Chain `AutoSplitExecuted` untuk Laporan Akurat
    // =========================================================================
    let taxWei = (amountWei * TAX_BPS) / BPS_DENOMINATOR;
    let savingsWei = (amountWei * SAVINGS_BPS) / BPS_DENOMINATOR;
    let operationalWei = amountWei - taxWei - savingsWei;
    let vaultSharesMinted = 0n;

    for (const log of splitReceipt.logs) {
      if (log.address.toLowerCase() !== merchantAddress.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({
          abi: MERCHANT_ACCOUNT_7702_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === 'AutoSplitExecuted') {
          taxWei = decoded.args.taxAmount;
          savingsWei = decoded.args.savingsAmount;
          operationalWei = decoded.args.operationalRetained;
          vaultSharesMinted = decoded.args.vaultSharesMinted;
          break;
        }
      } catch {
        // Lewati log dari kontrak lain (Transfer, TaxAccrued, Deposit, dll.)
      }
    }

    const record: QrisSimulationRecord = {
      id: qrisRefString,
      qrisReferenceId,
      merchantAddress,
      relayerAddress: relayerAccount.address,
      mintTxHash,
      splitTxHash,
      txType,
      explorerUrls: {
        mintTx: `${config.explorerBaseUrl}/tx/${mintTxHash}`,
        splitTx: `${config.explorerBaseUrl}/tx/${splitTxHash}`,
      },
      breakdown: {
        grossIDR: formatUnits(amountWei, 18),
        taxPPhIDR: formatUnits(taxWei, 18),
        operationalIDR: formatUnits(operationalWei, 18),
        savingsYieldIDR: formatUnits(savingsWei, 18),
        vaultSharesMinted: formatUnits(vaultSharesMinted, 21), // 18 decimals + 3 _decimalsOffset
        bps: {
          tax: 50,
          operational: 2000,
          savings: 7950,
        },
      },
      timestamp: new Date().toISOString(),
    };

    simulationHistory.unshift(record);
    return record;
  });
}
