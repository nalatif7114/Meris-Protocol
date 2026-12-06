import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeFunctionData,
  formatUnits,
  http,
  keccak256,
  parseSignature,
  parseUnits,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import {
  ERC20_PERMIT_TYPES,
  IDRX_SAVINGS_VAULT_ABI,
  MERCHANT_ACCOUNT_7702_ABI,
  MERCHANT_CREDIT_LINE_ABI,
  MOCK_IDRX_ABI,
  SESSION_AUTHORIZATION_TYPES,
  SWEEP_CONFIGURATION_TYPES,
} from './abis.js';
import { config } from './config.js';

export interface SplitBreakdown {
  grossIDR: string;
  repaidAmountIDR: string;
  taxPPhIDR: string;
  operationalIDR: string;
  savingsYieldIDR: string;
  baseSavingsIDR: string;
  sweptToVaultIDR: string;
  vaultSharesMinted: string;
  bps: {
    tax: 50;
    operational: 2000;
    savings: 7950;
    autoRepay: 1500;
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

export interface YieldSimulationResult {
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

export interface OperationalWithdrawalResult {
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

export interface SweepConfigResult {
  txHash: Hex;
  merchantAddress: Address;
  opexCapIDR: string;
  autoSweepEnabled: boolean;
  gasSponsoredBy: Address;
  explorerUrl: string;
  timestamp: string;
}

export interface CreditDrawResult {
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

const simulationHistory: QrisSimulationRecord[] = [];
let relayerQueue: Promise<unknown> = Promise.resolve();

function enqueueRelayerJob<T>(job: () => Promise<T>): Promise<T> {
  const next = relayerQueue.then(job, job);
  relayerQueue = next.catch(() => undefined);
  return next;
}

function getExpected7702Designator(implementation: Address): string {
  return `0xef0100${implementation.slice(2).toLowerCase()}`;
}

/**
 * Menemukan alamat `MerchantCreditLine` aktif baik dari `.env` maupun dari fungsi `activeCreditLine()`
 * pada kontrak `MerchantAccount7702` Stage 5.
 */
export async function resolveCreditLineAddress(): Promise<{
  creditLineAddress: Address | null;
  supportsStage5: boolean;
}> {
  if (config.contracts.merchantCreditLine) {
    return { creditLineAddress: config.contracts.merchantCreditLine, supportsStage5: true };
  }
  try {
    const onChainCreditLine = await publicClient.readContract({
      address: config.contracts.merchantAccount7702,
      abi: MERCHANT_ACCOUNT_7702_ABI,
      functionName: 'activeCreditLine',
    });
    const addr = onChainCreditLine.toLowerCase() === zeroAddress ? null : onChainCreditLine;
    return { creditLineAddress: addr, supportsStage5: true };
  } catch {
    return { creditLineAddress: null, supportsStage5: false };
  }
}

export function getRecentSimulations(merchantAddress?: Address): QrisSimulationRecord[] {
  if (!merchantAddress) return simulationHistory.slice(0, 50);
  const target = merchantAddress.toLowerCase();
  return simulationHistory.filter((item) => item.merchantAddress.toLowerCase() === target).slice(0, 50);
}

/**
 * Menjalankan alur end-to-end QRIS -> MockIDRX -> EIP-7702 Settlement (termasuk 15% Auto-Repay & OpEx Auto-Sweep).
 * Kompatibel mundur dengan implementasi kontrak Stage 4 maupun Stage 5.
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

    const { supportsStage5 } = await resolveCreditLineAddress();

    const qrisRefString = `KORA-QRIS-${Date.now()}-${merchantAddress.slice(2, 8).toUpperCase()}`;
    const qrisReferenceId = keccak256(toHex(qrisRefString));

    // 1. Mint MockIDRX ke EOA Merchant
    const mintTxHash = await relayerWalletClient.sendTransaction({
      to: config.contracts.mockIdrx,
      data: encodeFunctionData({
        abi: MOCK_IDRX_ABI,
        functionName: 'simulateQRISSettlement',
        args: [merchantAddress, amountWei, qrisReferenceId],
      }),
    });

    const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintTxHash });
    if (mintReceipt.status !== 'success') {
      throw new Error(`Transaksi mint MockIDRX gagal (tx: ${mintTxHash})`);
    }

    // 2. Cek Delegasi EIP-7702 & Otorisasi Session Key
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

    // 3. Eksekusi EIP-7702 Settlement oleh Relayer
    let splitTxHash: Hex;
    let txType: 'eip7702' | 'eip1559';

    if (isDemoMerchant && demoMerchantAccount) {
      const authorization = await relayerWalletClient.signAuthorization({
        account: demoMerchantAccount,
        contractAddress: config.contracts.merchantAccount7702,
      });

      let callData: Hex;

      if (!isDelegated || !isRelayerAuthorized) {
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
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

        callData = supportsStage5
          ? encodeFunctionData({
              abi: MERCHANT_ACCOUNT_7702_ABI,
              functionName: 'initializeAndSplitSettlementWithSig',
              args: [amountWei, relayerAccount.address, 0n, deadline, merchantSignature],
            })
          : encodeFunctionData({
              abi: MERCHANT_ACCOUNT_7702_ABI,
              functionName: 'initializeAndAutoSplitWithSig',
              args: [amountWei, relayerAccount.address, 0n, deadline, merchantSignature],
            });
      } else {
        callData = supportsStage5
          ? encodeFunctionData({
              abi: MERCHANT_ACCOUNT_7702_ABI,
              functionName: 'executeSplitSettlement',
              args: [amountWei],
            })
          : encodeFunctionData({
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
      if (!isDelegated || !isRelayerAuthorized) {
        throw new Error(
          `Merchant EOA (${merchantAddress}) belum mendelegasikan EIP-7702 ke MerchantAccount7702 ` +
            `atau belum mengotorisasi Relayer (${relayerAccount.address}).`
        );
      }

      const callData = supportsStage5
        ? encodeFunctionData({
            abi: MERCHANT_ACCOUNT_7702_ABI,
            functionName: 'executeSplitSettlement',
            args: [amountWei],
          })
        : encodeFunctionData({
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
      throw new Error(`Transaksi settlement gagal on-chain (tx: ${splitTxHash})`);
    }

    // 4. Dekode Event SplitSettlementExecuted (Stage 5) atau AutoSplitExecuted (Stage 1-4)
    let repaidWei = 0n;
    let taxWei = (amountWei * TAX_BPS) / BPS_DENOMINATOR;
    let baseSavingsWei = (amountWei * SAVINGS_BPS) / BPS_DENOMINATOR;
    let sweptWei = 0n;
    let operationalWei = amountWei - taxWei - baseSavingsWei;
    let vaultSharesMinted = 0n;

    for (const log of splitReceipt.logs) {
      if (log.address.toLowerCase() !== merchantAddress.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({
          abi: MERCHANT_ACCOUNT_7702_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === 'SplitSettlementExecuted') {
          repaidWei = decoded.args.repaidAmount;
          taxWei = decoded.args.taxAmount;
          baseSavingsWei = decoded.args.baseSavingsAmount;
          sweptWei = decoded.args.sweptToVaultAmount;
          operationalWei = decoded.args.operationalRetained;
          vaultSharesMinted = decoded.args.vaultSharesMinted;
          break;
        }
        if (decoded.eventName === 'AutoSplitExecuted') {
          taxWei = decoded.args.taxAmount;
          baseSavingsWei = decoded.args.savingsAmount;
          operationalWei = decoded.args.operationalRetained;
          vaultSharesMinted = decoded.args.vaultSharesMinted;
        }
      } catch {
        // Lewati log event dari kontrak lain
      }
    }

    const totalSavingsWei = baseSavingsWei + sweptWei;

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
        repaidAmountIDR: formatUnits(repaidWei, 18),
        taxPPhIDR: formatUnits(taxWei, 18),
        operationalIDR: formatUnits(operationalWei, 18),
        savingsYieldIDR: formatUnits(totalSavingsWei, 18),
        baseSavingsIDR: formatUnits(baseSavingsWei, 18),
        sweptToVaultIDR: formatUnits(sweptWei, 18),
        vaultSharesMinted: formatUnits(vaultSharesMinted, 21),
        bps: {
          tax: 50,
          operational: 2000,
          savings: 7950,
          autoRepay: 1500,
        },
      },
      timestamp: new Date().toISOString(),
    };

    simulationHistory.unshift(record);
    return record;
  });
}

/**
 * STAGE 5: Mengatur aturan `opexCapIDR` dan `autoSweepEnabled` secara gasless via tanda tangan EIP-712 pemilik EOA.
 */
export async function configureMerchantSweepGasless(params: {
  merchantAddress: Address;
  opexCapIDR: number | string;
  autoSweepEnabled: boolean;
}): Promise<SweepConfigResult> {
  return enqueueRelayerJob(async () => {
    const { merchantAddress, opexCapIDR, autoSweepEnabled } = params;
    const { supportsStage5 } = await resolveCreditLineAddress();
    if (!supportsStage5) {
      throw new Error(
        'Kontrak MerchantAccount7702 aktif belum diperbarui ke Stage 5. Jalankan script/DeployStage5.s.sol terlebih dahulu.'
      );
    }

    const opexCapWei = parseUnits(String(opexCapIDR).trim(), 18);

    const isDemoMerchant =
      demoMerchantAccount !== undefined &&
      demoMerchantAccount.address.toLowerCase() === merchantAddress.toLowerCase();

    if (!isDemoMerchant || !demoMerchantAccount) {
      throw new Error(
        `Konfigurasi gasless memerlukan tanda tangan EIP-712 dari pemilik EOA (${merchantAddress}). Pastikan DEMO_MERCHANT_PRIVATE_KEY sesuai.`
      );
    }

    const currentCode = (await publicClient.getCode({ address: merchantAddress }))?.toLowerCase();
    const isDelegated = currentCode === getExpected7702Designator(config.contracts.merchantAccount7702);

    let sigNonce = 0n;
    if (isDelegated) {
      try {
        const [, , , nonce] = await publicClient.readContract({
          address: merchantAddress,
          abi: MERCHANT_ACCOUNT_7702_ABI,
          functionName: 'getAccountingStats',
        });
        sigNonce = nonce;
      } catch {
        sigNonce = 0n;
      }
    }

    const authorization = await relayerWalletClient.signAuthorization({
      account: demoMerchantAccount,
      contractAddress: config.contracts.merchantAccount7702,
    });

    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    const merchantSignature = await demoMerchantAccount.signTypedData({
      domain: {
        name: 'KoraMerchantAccount7702',
        version: '1',
        chainId: baseSepolia.id,
        verifyingContract: merchantAddress,
      },
      types: SWEEP_CONFIGURATION_TYPES,
      primaryType: 'SweepConfiguration',
      message: {
        merchantEOA: merchantAddress,
        opexCapIDR: opexCapWei,
        autoSweepEnabled,
        nonce: sigNonce,
        deadline,
      },
    });

    const txHash = await relayerWalletClient.sendTransaction({
      type: 'eip7702',
      to: merchantAddress,
      data: encodeFunctionData({
        abi: MERCHANT_ACCOUNT_7702_ABI,
        functionName: 'configureSweepWithSig',
        args: [opexCapWei, autoSweepEnabled, deadline, merchantSignature],
      }),
      authorizationList: [authorization],
    });

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') {
      throw new Error(`Transaksi configureSweepWithSig gagal on-chain (tx: ${txHash})`);
    }

    return {
      txHash,
      merchantAddress,
      opexCapIDR: formatUnits(opexCapWei, 18),
      autoSweepEnabled,
      gasSponsoredBy: relayerAccount.address,
      explorerUrl: `${config.explorerBaseUrl}/tx/${txHash}`,
      timestamp: new Date().toISOString(),
    };
  });
}

/**
 * STAGE 5: Mencairkan fasilitas pinjaman modal kerja `MerchantCreditLine` secara gasless untuk merchant
 * yang memenuhi syarat skor kredit on-chain (`getCreditProfile`).
 */
export async function drawMerchantWorkingCapitalGasless(params: {
  merchantAddress: Address;
  amountIDR: number | string;
}): Promise<CreditDrawResult> {
  return enqueueRelayerJob(async () => {
    const { merchantAddress, amountIDR } = params;
    const amountWei = parseUnits(String(amountIDR).trim(), 18);
    if (amountWei <= 0n) {
      throw new Error('Nominal pencairan modal kerja harus lebih besar dari Rp 0.');
    }

    const { creditLineAddress } = await resolveCreditLineAddress();
    if (!creditLineAddress) {
      throw new Error(
        'Kontrak MerchantCreditLine belum dikonfigurasi. Jalankan script/DeployStage5.s.sol lalu perbarui alamat di .env.'
      );
    }

    const [profile, currentDebt] = await Promise.all([
      publicClient.readContract({
        address: config.contracts.merchantAccount7702,
        abi: MERCHANT_ACCOUNT_7702_ABI,
        functionName: 'getCreditProfile',
        args: [merchantAddress],
      }),
      publicClient.readContract({
        address: creditLineAddress,
        abi: MERCHANT_CREDIT_LINE_ABI,
        functionName: 'activeDebtIDR',
        args: [merchantAddress],
      }),
    ]);

    if (!profile.eligible || profile.maxCreditLimitIDR === 0n) {
      throw new Error(
        `Skor kredit merchant saat ini (${profile.creditScore}/1000) belum memenuhi ambang kelayakan (min 400). ` +
          `Jalankan minimal 1 transaksi QRIS untuk membangun histori arus kas on-chain.`
      );
    }

    if (currentDebt + amountWei > profile.maxCreditLimitIDR) {
      const available =
        profile.maxCreditLimitIDR > currentDebt ? profile.maxCreditLimitIDR - currentDebt : 0n;
      throw new Error(
        `Nominal melebihi sisa plafon kredit tersedia (Tersedia: Rp ${formatUnits(available, 18)}, Diminta: Rp ${formatUnits(amountWei, 18)}).`
      );
    }

    const txHash = await relayerWalletClient.sendTransaction({
      to: creditLineAddress,
      data: encodeFunctionData({
        abi: MERCHANT_CREDIT_LINE_ABI,
        functionName: 'drawCredit',
        args: [merchantAddress, amountWei],
      }),
    });

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') {
      throw new Error(`Transaksi drawCredit gagal on-chain (tx: ${txHash})`);
    }

    const [activeDebtAfter, liquidAfter] = await Promise.all([
      publicClient.readContract({
        address: creditLineAddress,
        abi: MERCHANT_CREDIT_LINE_ABI,
        functionName: 'activeDebtIDR',
        args: [merchantAddress],
      }),
      publicClient.readContract({
        address: config.contracts.mockIdrx,
        abi: MOCK_IDRX_ABI,
        functionName: 'balanceOf',
        args: [merchantAddress],
      }),
    ]);

    return {
      txHash,
      creditLineAddress,
      merchantAddress,
      principalDrawnIDR: formatUnits(amountWei, 18),
      activeDebtAfterIDR: formatUnits(activeDebtAfter, 18),
      maxCreditLimitIDR: formatUnits(profile.maxCreditLimitIDR, 18),
      creditScore: Number(profile.creditScore),
      liquidBalanceAfterIDR: formatUnits(liquidAfter, 18),
      gasSponsoredBy: relayerAccount.address,
      explorerUrl: `${config.explorerBaseUrl}/tx/${txHash}`,
      timestamp: new Date().toISOString(),
    };
  });
}

/**
 * Menyimulasikan distribusi imbal hasil (yield) harian ke `IDRXSavingsVault` (ERC-4626).
 */
export async function simulateVaultYieldDistribution(params: {
  yieldAmountIDR: number | string;
}): Promise<YieldSimulationResult> {
  return enqueueRelayerJob(async () => {
    const yieldAmountWei = parseUnits(String(params.yieldAmountIDR).trim(), 18);
    if (yieldAmountWei <= 0n) {
      throw new Error('Nominal yieldAmountIDR harus lebih besar dari 0.');
    }

    const [totalSupply, totalAssetsBefore, strategistRole] = await Promise.all([
      publicClient.readContract({
        address: config.contracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'totalSupply',
      }),
      publicClient.readContract({
        address: config.contracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'totalAssets',
      }),
      publicClient.readContract({
        address: config.contracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'STRATEGIST_ROLE',
      }),
    ]);

    if (totalSupply === 0n) {
      throw new Error(
        'IDRXSavingsVault belum memiliki deposan aktif (totalSupply = 0). Jalankan minimal 1 simulasi pembayaran QRIS terlebih dahulu.'
      );
    }

    const isStrategist = await publicClient.readContract({
      address: config.contracts.idrxSavingsVault,
      abi: IDRX_SAVINGS_VAULT_ABI,
      functionName: 'hasRole',
      args: [strategistRole, relayerAccount.address],
    });

    let txHash: Hex;
    let method: 'distributeYield' | 'directMintDonation';

    if (isStrategist) {
      const mintHash = await relayerWalletClient.sendTransaction({
        to: config.contracts.mockIdrx,
        data: encodeFunctionData({
          abi: MOCK_IDRX_ABI,
          functionName: 'mint',
          args: [relayerAccount.address, yieldAmountWei],
        }),
      });
      const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintHash });
      if (mintReceipt.status !== 'success') {
        throw new Error(`Gagal mencetak MockIDRX yield untuk strategist (tx: ${mintHash})`);
      }

      const approveHash = await relayerWalletClient.sendTransaction({
        to: config.contracts.mockIdrx,
        data: encodeFunctionData({
          abi: MOCK_IDRX_ABI,
          functionName: 'approve',
          args: [config.contracts.idrxSavingsVault, yieldAmountWei],
        }),
      });
      const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveHash });
      if (approveReceipt.status !== 'success') {
        throw new Error(`Gagal approve MockIDRX ke IDRXSavingsVault (tx: ${approveHash})`);
      }

      txHash = await relayerWalletClient.sendTransaction({
        to: config.contracts.idrxSavingsVault,
        data: encodeFunctionData({
          abi: IDRX_SAVINGS_VAULT_ABI,
          functionName: 'distributeYield',
          args: [yieldAmountWei],
        }),
      });
      const distributeReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (distributeReceipt.status !== 'success') {
        throw new Error(`Transaksi distributeYield gagal on-chain (tx: ${txHash})`);
      }
      method = 'distributeYield';
    } else {
      txHash = await relayerWalletClient.sendTransaction({
        to: config.contracts.mockIdrx,
        data: encodeFunctionData({
          abi: MOCK_IDRX_ABI,
          functionName: 'mint',
          args: [config.contracts.idrxSavingsVault, yieldAmountWei],
        }),
      });
      const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (mintReceipt.status !== 'success') {
        throw new Error(`Transaksi mint yield ke vault gagal on-chain (tx: ${txHash})`);
      }
      method = 'directMintDonation';
    }

    const [totalAssetsAfter, totalYieldDistributedAfter] = await Promise.all([
      publicClient.readContract({
        address: config.contracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'totalAssets',
      }),
      publicClient.readContract({
        address: config.contracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'totalYieldDistributed',
      }),
    ]);

    return {
      txHash,
      method,
      yieldAmountIDR: formatUnits(yieldAmountWei, 18),
      totalAssetsBeforeIDR: formatUnits(totalAssetsBefore, 18),
      totalAssetsAfterIDR: formatUnits(totalAssetsAfter, 18),
      totalYieldDistributedIDR: formatUnits(totalYieldDistributedAfter, 18),
      gasSponsoredBy: relayerAccount.address,
      explorerUrl: `${config.explorerBaseUrl}/tx/${txHash}`,
      timestamp: new Date().toISOString(),
    };
  });
}

/**
 * Mengirimkan dana operasional cair (porsi 20% di EOA merchant) tanpa gas bagi merchant via EIP-2612 Permit.
 */
export async function withdrawOperationalGasless(params: {
  merchantAddress: Address;
  toAddress: Address;
  amountIDR: number | string;
}): Promise<OperationalWithdrawalResult> {
  return enqueueRelayerJob(async () => {
    const { merchantAddress, toAddress, amountIDR } = params;
    if (toAddress.toLowerCase() === zeroAddress) {
      throw new Error('Alamat penerima (toAddress) tidak boleh zero address.');
    }

    const amountWei = parseUnits(String(amountIDR).trim(), 18);
    if (amountWei <= 0n) {
      throw new Error('Nominal pengiriman operasional harus lebih besar dari 0.');
    }

    const currentBalance = await publicClient.readContract({
      address: config.contracts.mockIdrx,
      abi: MOCK_IDRX_ABI,
      functionName: 'balanceOf',
      args: [merchantAddress],
    });

    if (currentBalance < amountWei) {
      throw new Error(
        `Saldo operasional cair tidak mencukupi. Tersedia: Rp ${formatUnits(currentBalance, 18)}, diminta: Rp ${formatUnits(amountWei, 18)}.`
      );
    }

    const isDemoMerchant =
      demoMerchantAccount !== undefined &&
      demoMerchantAccount.address.toLowerCase() === merchantAddress.toLowerCase();

    let txHash: Hex;
    let permitTxHash: Hex | undefined;
    let executionMode: OperationalWithdrawalResult['executionMode'];

    if (isDemoMerchant && demoMerchantAccount) {
      const [tokenName, permitNonce] = await Promise.all([
        publicClient.readContract({
          address: config.contracts.mockIdrx,
          abi: MOCK_IDRX_ABI,
          functionName: 'name',
        }),
        publicClient.readContract({
          address: config.contracts.mockIdrx,
          abi: MOCK_IDRX_ABI,
          functionName: 'nonces',
          args: [merchantAddress],
        }),
      ]);

      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const permitSignature = await demoMerchantAccount.signTypedData({
        domain: {
          name: tokenName,
          version: '1',
          chainId: baseSepolia.id,
          verifyingContract: config.contracts.mockIdrx,
        },
        types: ERC20_PERMIT_TYPES,
        primaryType: 'Permit',
        message: {
          owner: merchantAddress,
          spender: relayerAccount.address,
          value: amountWei,
          nonce: permitNonce,
          deadline,
        },
      });

      const parsedSig = parseSignature(permitSignature);
      const v = Number(parsedSig.v ?? BigInt(27 + parsedSig.yParity));

      permitTxHash = await relayerWalletClient.sendTransaction({
        to: config.contracts.mockIdrx,
        data: encodeFunctionData({
          abi: MOCK_IDRX_ABI,
          functionName: 'permit',
          args: [merchantAddress, relayerAccount.address, amountWei, deadline, v, parsedSig.r, parsedSig.s],
        }),
      });
      const permitReceipt = await publicClient.waitForTransactionReceipt({ hash: permitTxHash });
      if (permitReceipt.status !== 'success') {
        throw new Error(`Transaksi EIP-2612 permit gagal on-chain (tx: ${permitTxHash})`);
      }

      txHash = await relayerWalletClient.sendTransaction({
        to: config.contracts.mockIdrx,
        data: encodeFunctionData({
          abi: MOCK_IDRX_ABI,
          functionName: 'transferFrom',
          args: [merchantAddress, toAddress, amountWei],
        }),
      });
      const transferReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (transferReceipt.status !== 'success') {
        throw new Error(`Transaksi transferFrom operasional gagal on-chain (tx: ${txHash})`);
      }
      executionMode = 'eip2612-gasless-permit';
    } else if (merchantAddress.toLowerCase() === relayerAccount.address.toLowerCase()) {
      txHash = await relayerWalletClient.sendTransaction({
        to: merchantAddress,
        data: encodeFunctionData({
          abi: MERCHANT_ACCOUNT_7702_ABI,
          functionName: 'withdrawOperational',
          args: [toAddress, amountWei],
        }),
      });
      const withdrawReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (withdrawReceipt.status !== 'success') {
        throw new Error(`Transaksi withdrawOperational gagal on-chain (tx: ${txHash})`);
      }
      executionMode = 'owner-withdraw-operational';
    } else {
      const allowance = await publicClient.readContract({
        address: config.contracts.mockIdrx,
        abi: MOCK_IDRX_ABI,
        functionName: 'allowance',
        args: [merchantAddress, relayerAccount.address],
      });

      if (allowance < amountWei) {
        throw new Error(
          `MerchantAccount7702.withdrawOperational dilindungi guard onlyOwner. ` +
            `Gunakan Demo Merchant EOA (gasless EIP-2612 Permit) atau berikan allowance MockIDRX ke Relayer (${relayerAccount.address}).`
        );
      }

      txHash = await relayerWalletClient.sendTransaction({
        to: config.contracts.mockIdrx,
        data: encodeFunctionData({
          abi: MOCK_IDRX_ABI,
          functionName: 'transferFrom',
          args: [merchantAddress, toAddress, amountWei],
        }),
      });
      const transferReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (transferReceipt.status !== 'success') {
        throw new Error(`Transaksi transferFrom gagal on-chain (tx: ${txHash})`);
      }
      executionMode = 'preapproved-transferFrom';
    }

    const remainingOperationalWei = await publicClient.readContract({
      address: config.contracts.mockIdrx,
      abi: MOCK_IDRX_ABI,
      functionName: 'balanceOf',
      args: [merchantAddress],
    });

    return {
      txHash,
      permitTxHash,
      merchantAddress,
      toAddress,
      amountIDR: formatUnits(amountWei, 18),
      remainingOperationalIDR: formatUnits(remainingOperationalWei, 18),
      executionMode,
      gasSponsoredBy: relayerAccount.address,
      explorerUrl: `${config.explorerBaseUrl}/tx/${txHash}`,
      permitExplorerUrl: permitTxHash ? `${config.explorerBaseUrl}/tx/${permitTxHash}` : undefined,
      timestamp: new Date().toISOString(),
    };
  });
}
