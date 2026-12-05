import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { isAddress, formatEther, type Address } from 'viem';
import { z } from 'zod';
import { config } from './config.js';
import {
  demoMerchantAccount,
  getRecentSimulations,
  publicClient,
  relayerAccount,
  simulateQrisPaymentAndAutoSplit,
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

/**
 * GET /api/health
 * Memeriksa status relayer, saldo gas Base Sepolia ETH, dan konfigurasi kontrak aktif.
 */
app.get('/api/health', async (_req: Request, res: Response) => {
  try {
    const balanceWei = await publicClient.getBalance({ address: relayerAccount.address });
    res.json({
      status: 'ok',
      network: 'base-sepolia',
      chainId: 84532,
      relayerAddress: relayerAccount.address,
      relayerBalanceETH: formatEther(balanceWei),
      demoMerchantAddress: demoMerchantAccount?.address ?? null,
      contracts: config.contracts,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown RPC error';
    res.status(500).json({ status: 'error', message });
  }
});

/**
 * GET /api/qris/transactions?merchant=0x...
 * Mengambil riwayat simulasi transaksi pembagian dana yang diproses oleh relayer.
 */
app.get('/api/qris/transactions', (req: Request, res: Response) => {
  const merchantParam = typeof req.query.merchant === 'string' ? req.query.merchant : undefined;
  const merchantAddress = merchantParam && isAddress(merchantParam) ? merchantParam : undefined;
  res.json({
    transactions: getRecentSimulations(merchantAddress),
  });
});

/**
 * POST /api/qris/simulate-payment
 * Body: { merchantAddress: "0x...", amountIDR: 150000 }
 * 1. Mencetak MockIDRX sebesar amountIDR ke merchantAddress.
 * 2. Mengeksekusi EIP-7702 executeAutoSplit (gasless bagi merchant, gas dibayar Relayer).
 * 3. Mengembalikan hash transaksi dan rincian pembagian 3 kantong (0,5% / 20% / 79,5%).
 */
app.post('/api/qris/simulate-payment', async (req: Request, res: Response) => {
  const parsed = simulatePaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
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
      message: 'Pembayaran QRIS berhasil disimulasikan dan dana telah dibagi otomatis via EIP-7702.',
      data: result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Terjadi kesalahan saat mengeksekusi relayer';
    console.error('[Relayer Error]', error);
    res.status(500).json({
      success: false,
      error: message,
    });
  }
});

app.listen(config.port, () => {
  console.log('==============================================================');
  console.log('  Kora-PayFi EIP-7702 Relayer Service (Base Sepolia - 84532)  ');
  console.log('==============================================================');
  console.log(`Listening on       : http://localhost:${config.port}`);
  console.log(`Relayer Sponsor    : ${relayerAccount.address}`);
  console.log(`Demo Merchant EOA  : ${demoMerchantAccount?.address ?? '(tidak dikonfigurasi)'}`);
  console.log(`Merchant7702 Impl  : ${config.contracts.merchantAccount7702}`);
  console.log('==============================================================');
});
