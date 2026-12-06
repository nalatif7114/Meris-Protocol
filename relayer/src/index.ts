import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { isAddress, formatEther, type Address } from 'viem';
import { z } from 'zod';
import { config } from './config.js';
import {
  configureMerchantSweepGasless,
  demoMerchantAccount,
  drawMerchantWorkingCapitalGasless,
  getRecentSimulations,
  publicClient,
  relayerAccount,
  resolveCreditLineAddress,
  simulateQrisPaymentAndAutoSplit,
  simulateVaultYieldDistribution,
  withdrawOperationalGasless,
} from './eip7702Service.js';

const app = express();

app.use(
  cors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
  })
);
app.use(express.json());

const simulatePaymentSchema = z.object({
  merchantAddress: z
    .string()
    .refine((val): val is Address => isAddress(val), {
      message: 'merchantAddress harus berupa alamat Ethereum valid (0x...)',
    }),
  amountIDR: z
    .union([z.number(), z.string()])
    .transform((val) => Number(val))
    .refine((val) => Number.isFinite(val) && val > 0, {
      message: 'amountIDR harus berupa angka positif lebih dari 0',
    }),
});

const simulateYieldSchema = z.object({
  yieldAmountIDR: z
    .union([z.number(), z.string()])
    .optional()
    .default(5000)
    .transform((val) => Number(val))
    .refine((val) => Number.isFinite(val) && val > 0, {
      message: 'yieldAmountIDR harus berupa angka positif lebih dari 0',
    }),
});

const withdrawOperationalSchema = z.object({
  merchantAddress: z
    .string()
    .refine((val): val is Address => isAddress(val), {
      message: 'merchantAddress harus berupa alamat Ethereum valid (0x...)',
    }),
  toAddress: z
    .string()
    .refine((val): val is Address => isAddress(val), {
      message: 'toAddress harus berupa alamat Ethereum valid (0x...)',
    }),
  amountIDR: z
    .union([z.number(), z.string()])
    .transform((val) => Number(val))
    .refine((val) => Number.isFinite(val) && val > 0, {
      message: 'amountIDR harus berupa angka positif lebih dari 0',
    }),
});

const configureSweepSchema = z.object({
  merchantAddress: z
    .string()
    .refine((val): val is Address => isAddress(val), {
      message: 'merchantAddress harus berupa alamat Ethereum valid (0x...)',
    }),
  opexCapIDR: z
    .union([z.number(), z.string()])
    .transform((val) => Number(val))
    .refine((val) => Number.isFinite(val) && val >= 0, {
      message: 'opexCapIDR harus berupa angka >= 0',
    }),
  autoSweepEnabled: z.boolean(),
});

const drawCreditSchema = z.object({
  merchantAddress: z
    .string()
    .refine((val): val is Address => isAddress(val), {
      message: 'merchantAddress harus berupa alamat Ethereum valid (0x...)',
    }),
  amountIDR: z
    .union([z.number(), z.string()])
    .transform((val) => Number(val))
    .refine((val) => Number.isFinite(val) && val > 0, {
      message: 'amountIDR harus berupa angka positif lebih dari 0',
    }),
});

/**
 * GET /api/health
 */
app.get('/api/health', async (_req: Request, res: Response) => {
  try {
    const [balanceWei, creditResolution] = await Promise.all([
      publicClient.getBalance({ address: relayerAccount.address }),
      resolveCreditLineAddress(),
    ]);

    res.json({
      status: 'ok',
      network: 'base-sepolia',
      chainId: 84532,
      relayerAddress: relayerAccount.address,
      relayerBalanceETH: formatEther(balanceWei),
      demoMerchantAddress: demoMerchantAccount?.address ?? null,
      supportsStage5: creditResolution.supportsStage5,
      contracts: {
        ...config.contracts,
        merchantCreditLine: creditResolution.creditLineAddress,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown RPC error';
    res.status(500).json({ status: 'error', message });
  }
});

/**
 * GET /api/qris/transactions?merchant=0x...
 */
app.get('/api/qris/transactions', (req: Request, res: Response) => {
  const merchantParam = typeof req.query.merchant === 'string' ? req.query.merchant : undefined;
  const merchantAddress = merchantParam && isAddress(merchantParam) ? merchantParam : undefined;
  res.json({
    transactions: getRecentSimulations(merchantAddress),
  });
});

/**
 * Handler bersama untuk `POST /api/qris/settle` dan `POST /api/qris/simulate-payment`.
 * Mengembalikan rincian pembagian dana termasuk `repaidAmountIDR` (15% Auto-Repay) dan `sweptToVaultIDR` (Auto-Sweep).
 */
async function handleQrisSettle(req: Request, res: Response): Promise<void> {
  const parsed = simulatePaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: 'Validasi payload gagal',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await simulateQrisPaymentAndAutoSplit({
      merchantAddress: parsed.data.merchantAddress,
      amountIDR: parsed.data.amountIDR,
    });

    res.status(200).json({
      success: true,
      message: 'Settlement QRIS berhasil dieksekusi secara atomik via EIP-7702.',
      data: result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Terjadi kesalahan saat mengeksekusi relayer';
    console.error('[Relayer Settle Error]', error);
    res.status(500).json({
      success: false,
      error: message,
    });
  }
}

app.post('/api/qris/settle', handleQrisSettle);
app.post('/api/qris/simulate-payment', handleQrisSettle);

/**
 * POST /api/vault/simulate-yield
 */
app.post('/api/vault/simulate-yield', async (req: Request, res: Response) => {
  const parsed = simulateYieldSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: 'Validasi payload simulate-yield gagal',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await simulateVaultYieldDistribution({
      yieldAmountIDR: parsed.data.yieldAmountIDR,
    });

    res.status(200).json({
      success: true,
      message: `Yield sebesar Rp ${parsed.data.yieldAmountIDR.toLocaleString('id-ID')} berhasil didistribusikan ke IDRXSavingsVault.`,
      data: result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Gagal menyimulasikan distribusi yield vault';
    console.error('[Yield Simulator Error]', error);
    res.status(500).json({
      success: false,
      error: message,
    });
  }
});

/**
 * POST /api/merchant/withdraw-operational
 */
app.post('/api/merchant/withdraw-operational', async (req: Request, res: Response) => {
  const parsed = withdrawOperationalSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: 'Validasi payload withdraw-operational gagal',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await withdrawOperationalGasless({
      merchantAddress: parsed.data.merchantAddress,
      toAddress: parsed.data.toAddress,
      amountIDR: parsed.data.amountIDR,
    });

    res.status(200).json({
      success: true,
      message: 'Dana operasional berhasil dikirim secara gasless ke alamat tujuan.',
      data: result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Gagal mengirim dana operasional merchant';
    console.error('[Withdraw Operational Error]', error);
    res.status(500).json({
      success: false,
      error: message,
    });
  }
});

/**
 * STAGE 5: POST /api/merchant/configure-sweep
 * Body: { merchantAddress: "0x...", opexCapIDR: 100000, autoSweepEnabled: true }
 */
app.post('/api/merchant/configure-sweep', async (req: Request, res: Response) => {
  const parsed = configureSweepSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: 'Validasi payload configure-sweep gagal',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await configureMerchantSweepGasless({
      merchantAddress: parsed.data.merchantAddress,
      opexCapIDR: parsed.data.opexCapIDR,
      autoSweepEnabled: parsed.data.autoSweepEnabled,
    });

    res.status(200).json({
      success: true,
      message: 'Aturan Dynamic OpEx Cap & Auto-Sweep berhasil diperbarui secara gasless.',
      data: result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Gagal memperbarui aturan auto-sweep';
    console.error('[Configure Sweep Error]', error);
    res.status(500).json({
      success: false,
      error: message,
    });
  }
});

/**
 * STAGE 5: POST /api/credit/draw
 * Body: { merchantAddress: "0x...", amountIDR: 100000 }
 */
app.post('/api/credit/draw', async (req: Request, res: Response) => {
  const parsed = drawCreditSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: 'Validasi payload credit/draw gagal',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await drawMerchantWorkingCapitalGasless({
      merchantAddress: parsed.data.merchantAddress,
      amountIDR: parsed.data.amountIDR,
    });

    res.status(200).json({
      success: true,
      message: 'Modal kerja berhasil dicairkan secara gasless ke saldo operasional merchant.',
      data: result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Gagal mencairkan fasilitas modal kerja';
    console.error('[Draw Credit Error]', error);
    res.status(500).json({
      success: false,
      error: message,
    });
  }
});

app.listen(config.port, () => {
  console.log('==============================================================');
  console.log('  Meris Protocol (Kora-PayFi) EIP-7702 Relayer - Stage 5      ');
  console.log('==============================================================');
  console.log(`Listening on       : http://localhost:${config.port}`);
  console.log(`Relayer Sponsor    : ${relayerAccount.address}`);
  console.log(`Demo Merchant EOA  : ${demoMerchantAccount?.address ?? '(tidak dikonfigurasi)'}`);
  console.log(`Merchant7702 Impl  : ${config.contracts.merchantAccount7702}`);
  console.log(`CreditLine Config  : ${config.contracts.merchantCreditLine ?? '(auto-detect on-chain)'}`);
  console.log('==============================================================');
});
