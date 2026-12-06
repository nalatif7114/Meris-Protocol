import { useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  QrCode,
  ShieldCheck,
  Sparkles,
  Wallet,
  AlertTriangle,
} from 'lucide-react';
import type { Address } from 'viem';
import { ENV } from '../config/wagmi';
import type { RelayerSimulateResponse, SplitTransactionItem } from '../types/kora';
import { buildDynamicQrisPayload, formatIDR, shortenAddress } from '../utils/format';

interface QrisCashierTabProps {
  merchantAddress: Address;
  onPaymentSuccess: (record: SplitTransactionItem) => void;
  onSwitchToVault: () => void;
}

const PRESET_AMOUNTS = [25_000, 50_000, 100_000, 150_000, 500_000];

export function QrisCashierTab({
  merchantAddress,
  onPaymentSuccess,
  onSwitchToVault,
}: QrisCashierTabProps) {
  const [amountInput, setAmountInput] = useState<string>('150000');
  const [invoiceSeed, setInvoiceSeed] = useState<number>(() => Math.floor(100000 + Math.random() * 900000));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<SplitTransactionItem | null>(null);

  const numericAmount = useMemo(() => {
    const cleaned = amountInput.replace(/[^0-9]/g, '');
    return cleaned ? Number(cleaned) : 0;
  }, [amountInput]);

  const previewSplit = useMemo(() => {
    const tax = numericAmount * 0.005;
    const savings = numericAmount * 0.795;
    const operational = numericAmount - tax - savings;
    return { tax, savings, operational };
  }, [numericAmount]);

  const invoiceId = `INV-${invoiceSeed}`;
  const qrisPayload = useMemo(
    () => buildDynamicQrisPayload(merchantAddress, numericAmount, invoiceId),
    [merchantAddress, numericAmount, invoiceId]
  );

  async function handleSimulateCustomerPayment() {
    if (numericAmount <= 0) {
      setErrorMessage('Masukkan nominal transaksi Rupiah yang valid (> Rp 0).');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setLastResult(null);
    setStatusMessage('1/2 Mencetak MockIDRX & mengirim transaksi EIP-7702 Gasless via Relayer...');

    try {
      const response = await fetch(`${ENV.relayerApiUrl}/api/qris/simulate-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantAddress,
          amountIDR: numericAmount,
        }),
      });

      const payload = (await response.json()) as RelayerSimulateResponse;
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal memproses simulasi pembayaran QRIS di Relayer.');
      }

      setStatusMessage('2/2 Terkonfirmasi di Base Sepolia! Dana telah terbagi atomik ke 3 kantong.');
      setLastResult(payload.data);
      setInvoiceSeed(Math.floor(100000 + Math.random() * 900000));
      onPaymentSuccess(payload.data);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Koneksi ke Backend Relayer gagal.';
      setErrorMessage(message);
      setStatusMessage(null);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Kolom Kiri: Input Nominal Kasir & Preview Auto-Split */}
      <div className="space-y-6 lg:col-span-7">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-white">Terminal Kasir QRIS Dinamis</h2>
              <p className="text-sm text-slate-400">
                Settlement otomatis QRIS ke MockIDRX & pembagian 3 kantong tanpa biaya gas untuk UMKM.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              <Sparkles className="h-3.5 w-3.5" />
              EIP-7702 Gasless
            </span>
          </div>

          {/* Input Nominal Rupiah */}
          <label className="mb-2 block text-xs font-medium uppercase tracking-wider text-slate-400">
            Nominal Pembayaran Pelanggan (IDR)
          </label>
          <div className="relative">
            <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-lg font-bold text-slate-400">
              Rp
            </span>
            <input
              type="text"
              inputMode="numeric"
              value={numericAmount > 0 ? numericAmount.toLocaleString('id-ID') : ''}
              onChange={(e) => setAmountInput(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="150.000"
              disabled={isSubmitting}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 py-4 pl-14 pr-4 font-mono text-2xl font-bold text-white outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
            />
          </div>

          {/* Preset Nominal Cepat */}
          <div className="mt-3 flex flex-wrap gap-2">
            {PRESET_AMOUNTS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isSubmitting}
                onClick={() => setAmountInput(String(preset))}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  numericAmount === preset
                    ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:border-slate-500 hover:text-white'
                }`}
              >
                {formatIDR(preset, false)}
              </button>
            ))}
          </div>

          {/* Preview Alokasi Atomik 3 Kantong */}
          <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Simulasi Pembagian Otomatis (1 Transaksi Atomik)
            </p>
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-full bg-sky-400" />
                  Saldo Operasional Cair (20,0%)
                </span>
                <span className="font-mono font-semibold text-sky-300">
                  {formatIDR(previewSplit.operational)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                  Tabungan Berbunga ERC-4626 (79,5%)
                </span>
                <span className="font-mono font-semibold text-emerald-300">
                  {formatIDR(previewSplit.savings)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                  Escrow Pajak PPh Final UMKM (0,5%)
                </span>
                <span className="font-mono font-semibold text-amber-300">
                  {formatIDR(previewSplit.tax)}
                </span>
              </div>
            </div>
          </div>

          {/* Tombol Aksi Utama */}
          <button
            type="button"
            onClick={handleSimulateCustomerPayment}
            disabled={isSubmitting || numericAmount <= 0}
            className="mt-6 flex w-full items-center justify-center gap-2.5 rounded-xl bg-emerald-500 px-6 py-4 text-base font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                Memproses EIP-7702 Gasless Auto-Split...
              </>
            ) : (
              <>
                <QrCode className="h-5 w-5" />
                Simulasikan Pelanggan Bayar ({formatIDR(numericAmount, false)})
              </>
            )}
          </button>

          {/* Status & Error */}
          {statusMessage && isSubmitting && (
            <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3.5 text-sm text-sky-200">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span>{statusMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-sm text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        {/* Struk Digital Hasil Eksekusi On-Chain */}
        {lastResult && (
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/30 p-5 shadow-lg">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-emerald-300">
                <CheckCircle2 className="h-5 w-5" />
                <h3 className="font-semibold">Pembayaran QRIS & Auto-Split Berhasil!</h3>
              </div>
              <span className="rounded-md bg-emerald-500/20 px-2.5 py-0.5 font-mono text-xs uppercase text-emerald-200">
                {lastResult.txType === 'eip7702' ? 'Type 0x04 (EIP-7702)' : 'Session Key Relayed'}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                <div className="text-slate-400">Operasional (20%)</div>
                <div className="mt-1 font-mono text-sm font-bold text-sky-300">
                  {formatIDR(lastResult.breakdown.operationalIDR)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                <div className="text-slate-400">Tabungan Yield (79,5%)</div>
                <div className="mt-1 font-mono text-sm font-bold text-emerald-300">
                  {formatIDR(lastResult.breakdown.savingsYieldIDR)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                <div className="text-slate-400">Escrow Pajak (0,5%)</div>
                <div className="mt-1 font-mono text-sm font-bold text-amber-300">
                  {formatIDR(lastResult.breakdown.taxPPhIDR)}
                </div>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-emerald-500/20 pt-3.5 text-xs">
              <div className="flex flex-wrap gap-3">
                <a
                  href={lastResult.explorerUrls.splitTx}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-emerald-300 underline-offset-2 hover:underline"
                >
                  Lihat Tx EIP-7702 di BaseScan
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                {lastResult.explorerUrls.mintTx && (
                  <a
                    href={lastResult.explorerUrls.mintTx}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-slate-300 underline-offset-2 hover:text-white hover:underline"
                  >
                    Tx Mint MockIDRX
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>

              <button
                type="button"
                onClick={onSwitchToVault}
                className="rounded-lg bg-slate-800 px-3 py-1.5 font-medium text-white transition hover:bg-slate-700"
              >
                Lihat Brankas Real-Time &rarr;
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Kolom Kanan: Kartu Standee QRIS Dinamis */}
      <div className="lg:col-span-5">
        <div className="flex h-full flex-col items-center justify-between rounded-2xl border border-slate-800 bg-gradient-to-b from-slate-900 to-slate-950 p-6 text-center shadow-xl">
          <div className="w-full">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div className="text-left">
                <span className="text-xs font-bold uppercase tracking-widest text-emerald-400">
                  QRIS DINAMIS
                </span>
                <h3 className="text-base font-bold text-white">Warung Kopi Nusantara</h3>
              </div>
              <span className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-300">
                {invoiceId}
              </span>
            </div>

            <div className="mt-5">
              <p className="text-xs text-slate-400">Total Tagihan</p>
              <p className="mt-1 font-mono text-3xl font-extrabold text-white">
                {formatIDR(numericAmount, false)}
              </p>
            </div>

            <div className="mx-auto mt-6 inline-block rounded-2xl bg-white p-5 shadow-2xl shadow-emerald-500/10">
              <QRCodeSVG
                value={qrisPayload}
                size={210}
                level="M"
                bgColor="#ffffff"
                fgColor="#0f172a"
              />
            </div>
          </div>

          <div className="mt-6 w-full space-y-2 rounded-xl border border-slate-800/80 bg-slate-900/60 p-3.5 text-left text-xs text-slate-400">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Wallet className="h-3.5 w-3.5 text-sky-400" />
                EOA Merchant
              </span>
              <span className="font-mono text-slate-200">{shortenAddress(merchantAddress, 6)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                Gas Fee Merchant
              </span>
              <span className="font-semibold text-emerald-400">Rp 0 (Disponsori Relayer)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
