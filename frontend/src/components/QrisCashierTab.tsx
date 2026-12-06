import { useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import type { Address } from 'viem';
import { ENV } from '../config/wagmi';
import type { RelayerSimulateResponse, SplitTransactionItem } from '../types/kora';
import { buildDynamicQrisPayload, formatIDR, shortenAddress } from '../utils/format';

interface QrisCashierTabProps {
  merchantAddress: Address;
  presetAmountIDR?: number | null;
  onPaymentSuccess: (record: SplitTransactionItem) => void;
  onSwitchToVault: () => void;
}

const PRESET_AMOUNTS = [25_000, 50_000, 100_000, 150_000, 500_000];

export function QrisCashierTab({
  merchantAddress,
  presetAmountIDR,
  onPaymentSuccess,
  onSwitchToVault,
}: QrisCashierTabProps) {
  const [amountInput, setAmountInput] = useState<string>(() =>
    presetAmountIDR && presetAmountIDR > 0 ? String(Math.floor(presetAmountIDR)) : '150000'
  );

  useEffect(() => {
    if (presetAmountIDR && presetAmountIDR > 0) {
      setAmountInput(String(Math.floor(presetAmountIDR)));
    }
  }, [presetAmountIDR]);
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
      const response = await fetch(`${ENV.relayerApiUrl}/api/qris/settle`, {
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

      setStatusMessage('2/2 Terkonfirmasi di Base Sepolia. Dana terbagi atomik ke 3 kantong.');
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

  const hasAmount = numericAmount > 0;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left Column: Terminal Amount Entry & Atomic Split Allocation */}
      <div className="space-y-4 lg:col-span-7">
        <section className="rounded-xl border border-white/[0.08] bg-[#111113] p-6">
          <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-widest text-[#71717A]">
                POS Settlement Terminal
              </p>
              <h1 className="mt-1 text-lg font-semibold tracking-tight text-[#FAFAFA]">
                Kasir QRIS Dinamis
              </h1>
            </div>
            <span className="rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-[#10B981]">
              EIP-7702 · 0 ETH Gas
            </span>
          </div>

          {/* Rupiah Amount Input */}
          <div className="mt-5">
            <div className="mb-2 flex items-center justify-between">
              <label
                htmlFor="qris-amount"
                className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]"
              >
                Nominal Tagihan (IDR)
              </label>
              <span className="font-mono text-[11px] text-[#71717A]">1 IDRX = Rp 1</span>
            </div>

            <div className="relative">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-mono text-lg font-medium text-[#71717A]">
                Rp
              </span>
              <input
                id="qris-amount"
                type="text"
                inputMode="numeric"
                value={numericAmount > 0 ? numericAmount.toLocaleString('id-ID') : ''}
                onChange={(e) => setAmountInput(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="150.000"
                disabled={isSubmitting}
                className="w-full rounded-lg border border-white/[0.1] bg-[#09090B] py-4 pl-14 pr-4 font-mono text-3xl font-semibold tracking-tight tabular-nums text-[#FAFAFA] outline-none transition-colors placeholder:text-[#3F3F46] focus:border-[#10B981] disabled:opacity-50"
              />
            </div>

            {/* Compact Monospace Presets */}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {PRESET_AMOUNTS.map((preset) => {
                const isSelected = numericAmount === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setAmountInput(String(preset))}
                    className={`rounded-md border px-3 py-1.5 font-mono text-xs tabular-nums transition-colors ${
                      isSelected
                        ? 'border-[#FAFAFA] bg-[#FAFAFA] font-semibold text-[#09090B]'
                        : 'border-white/[0.08] bg-[#09090B] text-[#A1A1AA] hover:border-white/20 hover:text-[#FAFAFA]'
                    }`}
                  >
                    {formatIDR(preset, false)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Stacked Horizontal Allocation Bar + Precision Ledger Breakdown */}
          <div className="mt-6 rounded-lg border border-white/[0.06] bg-[#09090B] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
                Alokasi Atomik On-Chain
              </span>
              <span className="font-mono text-[10px] tabular-nums text-[#71717A]">
                2000 + 7950 + 50 = 10,000 BPS
              </span>
            </div>

            {/* Animated Stacked Bar (20% | 79.5% | 0.5%) */}
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[#18181B]">
              <div
                style={{ width: hasAmount ? '20%' : '0%' }}
                className="h-full bg-[#E4E4E7] transition-all duration-500 ease-out"
                title="Operasional Cair: 20,0%"
              />
              <div
                style={{ width: hasAmount ? '78.5%' : '0%' }}
                className="h-full border-l border-[#09090B] bg-[#10B981] transition-all duration-500 ease-out"
                title="Tabungan Yield sIDRX: 79,5%"
              />
              <div
                style={{ width: hasAmount ? '1.5%' : '0%' }}
                className="h-full border-l border-[#09090B] bg-[#F59E0B] transition-all duration-500 ease-out"
                title="Escrow Pajak PPh Final: 0,5%"
              />
            </div>

            <div className="mt-4 divide-y divide-white/[0.06] text-xs">
              <div className="flex items-center justify-between py-2.5 first:pt-0">
                <div className="flex items-center gap-2.5">
                  <span className="h-2 w-2 rounded-sm bg-[#E4E4E7]" />
                  <span className="text-[#E4E4E7]">Operasional Cair (EOA)</span>
                  <span className="font-mono text-[10px] text-[#71717A]">20.0%</span>
                </div>
                <span className="font-mono font-medium tabular-nums text-[#FAFAFA]">
                  {formatIDR(previewSplit.operational)}
                </span>
              </div>

              <div className="flex items-center justify-between py-2.5">
                <div className="flex items-center gap-2.5">
                  <span className="h-2 w-2 rounded-sm bg-[#10B981]" />
                  <span className="text-[#E4E4E7]">Tabungan Yield ERC-4626 (`sIDRX`)</span>
                  <span className="font-mono text-[10px] text-[#10B981]">79.5%</span>
                </div>
                <span className="font-mono font-medium tabular-nums text-[#10B981]">
                  {formatIDR(previewSplit.savings)}
                </span>
              </div>

              <div className="flex items-center justify-between py-2.5 last:pb-0">
                <div className="flex items-center gap-2.5">
                  <span className="h-2 w-2 rounded-sm bg-[#F59E0B]" />
                  <span className="text-[#E4E4E7]">Escrow Pajak PPh Final (30 Hari)</span>
                  <span className="font-mono text-[10px] text-[#F59E0B]">0.5%</span>
                </div>
                <span className="font-mono font-medium tabular-nums text-[#F59E0B]">
                  {formatIDR(previewSplit.tax)}
                </span>
              </div>
            </div>
          </div>

          {/* Primary Settlement Trigger */}
          <button
            type="button"
            onClick={handleSimulateCustomerPayment}
            disabled={isSubmitting || numericAmount <= 0}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-[#10B981] px-5 py-3.5 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#34D399] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Menjalankan EIP-7702 Gasless Auto-Split...</span>
              </>
            ) : (
              <>
                <span>Simulasikan Pelanggan Bayar</span>
                <span className="font-mono tabular-nums">({formatIDR(numericAmount, false)})</span>
              </>
            )}
          </button>

          {/* Inline Execution Feedback */}
          {statusMessage && isSubmitting && (
            <div className="mt-3 flex items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#09090B] px-3.5 py-2.5 font-mono text-xs text-[#A1A1AA]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#10B981]" />
              <span>{statusMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}
        </section>

        {/* Settlement Receipt Strip */}
        {lastResult && (
          <section className="rounded-xl border border-[#10B981]/30 bg-[#111113] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#FAFAFA]">
                <CheckCircle2 className="h-4 w-4 text-[#10B981]" />
                <span>Settlement Terkonfirmasi di Base Sepolia</span>
              </div>
              <span className="rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] uppercase text-[#10B981]">
                {lastResult.txType === 'eip7702' ? 'Type 0x04 · EIP-7702' : 'Session Key Relayed'}
              </span>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                  Operasional (20%)
                </div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#FAFAFA]">
                  {formatIDR(lastResult.breakdown.operationalIDR)}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                  Tabungan sIDRX (Total)
                </div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#10B981]">
                  {formatIDR(lastResult.breakdown.savingsYieldIDR)}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                  Escrow PPh (0.5%)
                </div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F59E0B]">
                  {formatIDR(lastResult.breakdown.taxPPhIDR)}
                </div>
              </div>
            </div>

            {/* Stage 5 Breakdown: 15% Auto-Repay & OpEx Cap Auto-Sweep (if triggered) */}
            {(Number(lastResult.breakdown.repaidAmountIDR ?? 0) > 0 ||
              Number(lastResult.breakdown.sweptToVaultIDR ?? 0) > 0) && (
              <div className="mt-3 divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#09090B] px-3.5 py-2 text-xs">
                {Number(lastResult.breakdown.repaidAmountIDR ?? 0) > 0 && (
                  <div className="flex items-center justify-between py-1.5">
                    <span className="font-mono text-[11px] text-[#A1A1AA]">
                      15% Auto-Repay Cicilan Modal Kerja
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-[#F59E0B]">
                      -{formatIDR(lastResult.breakdown.repaidAmountIDR ?? '0')}
                    </span>
                  </div>
                )}
                {Number(lastResult.breakdown.sweptToVaultIDR ?? 0) > 0 && (
                  <div className="flex items-center justify-between py-1.5">
                    <span className="font-mono text-[11px] text-[#A1A1AA]">
                      Auto-Sweep Kelebihan OpEx &rarr; `sIDRX` Vault
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-[#10B981]">
                      +{formatIDR(lastResult.breakdown.sweptToVaultIDR ?? '0')}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
              <div className="flex flex-wrap items-center gap-4 font-mono">
                <a
                  href={lastResult.explorerUrls.splitTx}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#10B981] hover:underline"
                >
                  Tx Auto-Split
                  <ExternalLink className="h-3 w-3" />
                </a>
                {lastResult.explorerUrls.mintTx && (
                  <a
                    href={lastResult.explorerUrls.mintTx}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#A1A1AA] hover:text-[#FAFAFA] hover:underline"
                  >
                    Tx Mint IDRX
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>

              <button
                type="button"
                onClick={onSwitchToVault}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#FAFAFA] transition-colors hover:border-white/25 hover:bg-[#27272A]"
              >
                <span>Buka Brankas Treasury</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </section>
        )}
      </div>

      {/* Right Column: Authentic Physical POS Terminal / High-Contrast Thermal Receipt Standee */}
      <div className="lg:col-span-5">
        <div className="rounded-xl border border-white/[0.08] bg-[#111113] p-4 sm:p-5">
          {/* Terminal Hardware Bezel Header */}
          <div className="mb-3.5 flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
              <span className="font-mono text-[10px] uppercase tracking-widest text-[#A1A1AA]">
                KORA TERMINAL // STAND-01
              </span>
            </div>
            <span className="font-mono text-[10px] tabular-nums text-[#71717A]">{invoiceId}</span>
          </div>

          {/* High-Contrast Physical Paper Receipt Surface (Scannable by Real Phone Cameras) */}
          <div className="relative overflow-hidden rounded-lg bg-[#FAFAFA] text-[#09090B] shadow-sm">
            {/* Receipt Top Merchant Header */}
            <div className="px-6 pb-4 pt-5 text-center">
              <div className="flex items-center justify-between border-b border-zinc-200 pb-3 text-left">
                <div>
                  <p className="font-mono text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                    QRIS DINAMIS · ID
                  </p>
                  <h2 className="mt-0.5 text-sm font-bold tracking-tight text-zinc-950">
                    WARUNG KOPI NUSANTARA
                  </h2>
                </div>
                <span className="rounded border border-zinc-300 bg-zinc-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-zinc-700">
                  NMID-KORA
                </span>
              </div>

              <div className="mt-4">
                <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                  Total Tagihan
                </p>
                <p className="mt-1 font-mono text-3xl font-bold tracking-tight tabular-nums text-zinc-950">
                  {formatIDR(numericAmount, false)}
                </p>
              </div>
            </div>

            {/* Scannable QR Viewport with Subtle Laser Scanline */}
            <div className="flex justify-center px-6 pb-5">
              <div className="relative inline-block rounded-md border border-zinc-200 bg-white p-3.5">
                {/* 4 Subtle Corner Viewfinder Brackets */}
                <span className="pointer-events-none absolute left-1.5 top-1.5 h-3 w-3 border-l-2 border-t-2 border-zinc-900" />
                <span className="pointer-events-none absolute right-1.5 top-1.5 h-3 w-3 border-r-2 border-t-2 border-zinc-900" />
                <span className="pointer-events-none absolute bottom-1.5 left-1.5 h-3 w-3 border-b-2 border-l-2 border-zinc-900" />
                <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-3 w-3 border-b-2 border-r-2 border-zinc-900" />

                {/* Subtle Animated Laser Scanline */}
                <div className="pointer-events-none absolute inset-x-3 top-0 z-10 h-[2px] animate-scanline bg-gradient-to-r from-transparent via-[#10B981] to-transparent" />

                <QRCodeSVG
                  value={qrisPayload}
                  size={200}
                  level="M"
                  bgColor="#FFFFFF"
                  fgColor="#09090B"
                />
              </div>
            </div>

            {/* Digital Perforated Tear-Line Divider with Side Cutouts */}
            <div className="relative flex items-center py-2">
              <span className="absolute -left-2.5 h-5 w-5 rounded-full bg-[#111113]" />
              <div className="receipt-perforation mx-4 h-px w-full" />
              <span className="absolute -right-2.5 h-5 w-5 rounded-full bg-[#111113]" />
            </div>

            {/* Receipt Telemetry Metadata Footer */}
            <div className="space-y-1.5 px-6 pb-5 pt-2 font-mono text-[11px] text-zinc-600">
              <div className="flex items-center justify-between">
                <span className="text-zinc-500">REF INVOICE</span>
                <span className="font-semibold text-zinc-900">{invoiceId}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-500">MERCHANT EOA</span>
                <span className="font-medium text-zinc-900">{shortenAddress(merchantAddress, 6)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-500">SETTLEMENT</span>
                <span className="font-medium text-zinc-900">BASE SEPOLIA · IDRX</span>
              </div>
              <div className="flex items-center justify-between border-t border-zinc-200 pt-2">
                <span className="text-zinc-500">MERCHANT GAS</span>
                <span className="font-semibold text-emerald-700">Rp 0 (RELAYER)</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
