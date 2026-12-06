import express from 'express';
import cors from 'cors';
import { isAddress, formatEther } from 'viem';
import { z } from 'zod';
import { config } from './config.js';
import { demoMerchantAccount, getRecentSimulations, publicClient, relayerAccount, simulateQrisPaymentAndAutoSplit, simulateVaultYieldDistribution, withdrawOperationalGasless, } from './eip7702Service.js';
const app = express();
app.use(cors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
}));
app.use(express.json());
const simulatePaymentSchema = z.object({
    merchantAddress: z
        .string()
        .refine((val) => isAddress(val), {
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
        .refine((val) => isAddress(val), {
        message: 'merchantAddress harus berupa alamat Ethereum valid (0x...)',
    }),
    toAddress: z
        .string()
        .refine((val) => isAddress(val), {
        message: 'toAddress harus berupa alamat Ethereum valid (0x...)',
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
app.get('/api/health', async (_req, res) => {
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
    }
    catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown RPC error';
        res.status(500).json({ status: 'error', message });
    }
});
/**
 * GET /api/qris/transactions?merchant=0x...
 * Mengambil riwayat simulasi transaksi pembagian dana yang diproses oleh relayer.
 */
app.get('/api/qris/transactions', (req, res) => {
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
app.post('/api/qris/simulate-payment', async (req, res) => {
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
    }
    catch (error) {
        const message = error instanceof Error ? error.message : 'Terjadi kesalahan saat mengeksekusi relayer';
        console.error('[Relayer Error]', error);
        res.status(500).json({
            success: false,
            error: message,
        });
    }
});
/**
 * POST /api/vault/simulate-yield
 * Body: { yieldAmountIDR?: 5000 }
 * Menyuntikkan yield harian ke IDRXSavingsVault (ERC-4626) agar convertToAssets per share sIDRX langsung naik on-chain.
 */
app.post('/api/vault/simulate-yield', async (req, res) => {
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
    }
    catch (error) {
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
 * Body: { merchantAddress: "0x...", toAddress: "0x...", amountIDR: 25000 }
 * Mengirim dana operasional cair (20%) dari EOA merchant ke toAddress secara gasless (gas dibayar Relayer).
 */
app.post('/api/merchant/withdraw-operational', async (req, res) => {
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
    }
    catch (error) {
        const message = error instanceof Error ? error.message : 'Gagal mengirim dana operasional merchant';
        console.error('[Withdraw Operational Error]', error);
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
