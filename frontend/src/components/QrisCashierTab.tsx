import { useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Plus,
} from 'lucide-react';
import type { Address } from 'viem';
import { ENV } from '../config/wagmi';
import type { RelayerSimulateResponse, SplitTransactionItem } from '../types/kora';
import {
  buildDynamicQrisPayload,
  formatIDR,
  formatUSDC,
  shortenAddress,
} from '../utils/format';

interface QrisCashierTabProps {
  merchantAddress: Address;
  merchantLabel?: string;
  exchangeRateIDR?: number;
  presetAmountIDR?: number | null;
  onPaymentSuccess: (record: SplitTransactionItem) => void;
  onSwitchToVault: () => void;
  onOpenOnboarding?: () => void;
}

type PaymentCurrency = 'IDRX' | 'USDC';

const PRESET_AMOUNTS_IDR = [25_000, 50_000, 100_000, 160_000, 500_000];
const PRESET_AMOUNTS_USDC = [5, 10, 15, 25, 50];
const DEFAULT_FX_RATE_IDR = 16_000;

function formatCleanUsdcInput(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '';
  return Number(val.toFixed(4)).toString();
}

export function QrisCashierTab({
  merchantAddress,
  merchantLabel,
  exchangeRateIDR = DEFAULT_FX_RATE_IDR,
  presetAmountIDR,
  onPaymentSuccess,
  onSwitchToVault,
  onOpenOnboarding,
}: QrisCashierTabProps) {
  const effectiveRate =
    Number.isFinite(exchangeRateIDR) && exchangeRateIDR > 0
      ? exchangeRateIDR
      : DEFAULT_FX_RATE_IDR;

  const [currency, setCurrency] = useState<PaymentCurrency>('IDRX');
  const [amountInput, setAmountInput] = useState<string>(() =>
    presetAmountIDR && presetAmountIDR > 0 ? String(Math.floor(presetAmountIDR)) : '160000'
  );

  useEffect(() => {
    if (presetAmountIDR && presetAmountIDR > 0) {
      setCurrency('IDRX');
      setAmountInput(String(Math.floor(presetAmountIDR)));
    }
  }, [presetAmountIDR]);

  const [invoiceSeed, setInvoiceSeed] = useState<number>(() =>
    Math.floor(100000 + Math.random() * 900000)
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<SplitTransactionItem | null>(null);

  const numericUsdcAmount = useMemo(() => {
    if (currency !== 'USDC') return 0;
    const parsed = Number(amountInput);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [currency, amountInput]);

  const effectiveIdrAmount = useMemo(() => {
    if (currency === 'USDC') {
      return numericUsdcAmount * effectiveRate;
    }
    const cleaned = amountInput.replace(/[^0-9]/g, '');
    return cleaned ? Number(cleaned) : 0;
  }, [currency, amountInput, numericUsdcAmount, effectiveRate]);

  const minIdrxAfterSlippage = useMemo(() => effectiveIdrAmount * 0.995, [effectiveIdrAmount]);

  const previewSplit = useMemo(() => {
    const tax = effectiveIdrAmount * 0.005;
    const savings = effectiveIdrAmount * 0.795;
    const operational = effectiveIdrAmount - tax - savings;
    return { tax, savings, operational };
  }, [effectiveIdrAmount]);

  function handleCurrencyChange(next: PaymentCurrency) {
    if (next === currency || isSubmitting) return;
    setErrorMessage(null);

    if (next === 'USDC') {
      const convertedUsdc =
        effectiveIdrAmount > 0 ? effectiveIdrAmount / effectiveRate : 10;
      setCurrency('USDC');
      setAmountInput(formatCleanUsdcInput(convertedUsdc) || '10');
    } else {
      const convertedIdr =
        numericUsdcAmount > 0 ? Math.round(numericUsdcAmount * effectiveRate) : 160_000;
      setCurrency('IDRX');
      setAmountInput(String(convertedIdr));
    }
  }

  function handleUsdcInputChange(raw: string) {
    const sanitized = raw.replace(/[^0-9.]/g, '');
    const parts = sanitized.split('.');
    const normalized =
      parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : sanitized;
    setAmountInput(normalized);
  }

  const invoiceId = `${currency === 'USDC' ? 'FX' : 'INV'}-${invoiceSeed}`;
  const qrisPayload = useMemo(
    () =>
      buildDynamicQrisPayload(
        merchantAddress,
        effectiveIdrAmount,
        invoiceId,
        currency,
        currency === 'USDC' ? numericUsdcAmount : undefined
      ),
    [merchantAddress, effectiveIdrAmount, invoiceId, currency, numericUsdcAmount]
  );

  async function handleSimulateCustomerPayment() {
    if (effectiveIdrAmount <= 0) {
      setErrorMessage(
        currency === 'USDC'
          ? 'Masukkan nominal pembayaran USDC yang valid (> $0.00).'
          : 'Masukkan nominal transaksi Rupiah yang valid (> Rp 0).'
      );
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setLastResult(null);

    const isUsdcMode = currency === 'USDC';
    setStatusMessage(
      isUsdcMode
        ? '1/2 Menjalankan Faucet USDC & Atomic Swap USDC -> IDRX via KoraSwapRouter...'
        : '1/2 Mencetak MockIDRX & mengirim transaksi EIP-7702 Gasless via Relayer...'
    );

    try {
      const endpoint = isUsdcMode
        ? `${ENV.relayerApiUrl}/api/qris/settle-usdc`
        : `${ENV.relayerApiUrl}/api/qris/settle`;

      const bodyPayload = isUsdcMode
        ? {
            merchantAddress,
            amountUSDC: numericUsdcAmount,
          }
        : {
            merchantAddress,
            amountIDR: Math.round(effectiveIdrAmount),
          };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });

      const payload = (await response.json()) as RelayerSimulateResponse;
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(
          payload.error ||
            (isUsdcMode
              ? 'Gagal memproses settlement lintas mata uang USDC di Relayer.'
              : 'Gagal memproses simulasi pembayaran QRIS di Relayer.')
        );
      }

      setStatusMessage(
        isUsdcMode
          ? '2/2 Atomic Swap USDC -> IDRX & Split 3 Brankas terkonfirmasi di Base Sepolia.'
          : '2/2 Terkonfirmasi di Base Sepolia. Dana terbagi atomik ke 3 kantong.'
      );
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

  const hasAmount = effectiveIdrAmount > 0;
  const displayMerchantName = (merchantLabel || 'WARUNG KOPI NUSANTARA').toUpperCase();

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left Column: Terminal Amount Entry, Currency Switcher & Atomic Split Allocation */}
      <div className="space-y-4 lg:col-span-7">
        <section className="rounded-xl border border-white/[0.08] bg-[#111113] p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-widest text-[#71717A]">
                POS Settlement Terminal
              </p>
              <h1 className="mt-1 text-lg font-semibold tracking-tight text-[#FAFAFA]">
                Kasir QRIS Dinamis
              </h1>
            </div>
            <div className="flex items-center gap-2">
              {onOpenOnboarding && (
                <button
                  type="button"
                  onClick={onOpenOnboarding}
                  className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#09090B] px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
                >
                  <Plus className="h-3 w-3" />
                  <span>Ganti / Buat Kasir</span>
                </button>
              )}
              <span className="rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-[#10B981]">
                EIP-7702 · 0 ETH Gas
              </span>
            </div>
          </div>

          {/* Stage 7: Payment Currency Switcher (IDRX Domestik vs USDC Tourist Pay) */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#09090B] p-1.5">
            <div className="grid flex-1 grid-cols-2 gap-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleCurrencyChange('IDRX')}
                className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                  currency === 'IDRX'
                    ? 'bg-[#FAFAFA] font-semibold text-[#09090B]'
                    : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
                }`}
              >
                <span className="font-mono text-[11px]">IDRX</span>
                <span className="hidden sm:inline">Domestik (Rp)</span>
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleCurrencyChange('USDC')}
                className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                  currency === 'USDC'
                    ? 'bg-[#10B981] font-semibold text-[#09090B]'
                    : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                <span className="font-mono text-[11px]">USDC</span>
                <span className="hidden sm:inline">Tourist Pay</span>
              </button>
            </div>

            {currency === 'USDC' && (
              <div className="flex items-center gap-1.5 rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2.5 py-1.5 font-mono text-[10px] tabular-nums text-[#10B981]">
                <ArrowLeftRight className="h-3 w-3" />
                <span>1 USDC = {formatIDR(effectiveRate, false)}</span>
              </div>
            )}
          </div>

          {/* Amount Input (IDR or USDC) */}
          <div className="mt-5">
            <div className="mb-2 flex items-center justify-between">
              <label
                htmlFor="qris-amount"
                className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]"
              >
                {currency === 'USDC'
                  ? 'Nominal Tagihan Turis (USDC)'
                  : 'Nominal Tagihan Domestik (IDR)'}
              </label>
              <span className="font-mono text-[11px] tabular-nums text-[#71717A]">
                {currency === 'USDC'
                  ? `Kurs On-Chain: 1 USDC = ${formatIDR(effectiveRate, false)}`
                  : '1 IDRX = Rp 1'}
              </span>
            </div>

            <div className="relative">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-mono text-lg font-medium text-[#71717A]">
                {currency === 'USDC' ? '$' : 'Rp'}
              </span>
              {currency === 'USDC' ? (
                <>
                  <input
                    id="qris-amount"
                    type="text"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => handleUsdcInputChange(e.target.value)}
                    placeholder="10.00"
                    disabled={isSubmitting}
                    className="w-full rounded-lg border border-white/[0.1] bg-[#09090B] py-4 pl-10 pr-20 font-mono text-3xl font-semibold tracking-tight tabular-nums text-[#FAFAFA] outline-none transition-colors placeholder:text-[#3F3F46] focus:border-[#10B981] disabled:opacity-50"
                  />
                  <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rounded border border-white/[0.08] bg-[#111113] px-2 py-1 font-mono text-xs font-semibold text-[#10B981]">
                    USDC
                  </span>
                </>
              ) : (
                <input
                  id="qris-amount"
                  type="text"
                  inputMode="numeric"
                  value={effectiveIdrAmount > 0 ? effectiveIdrAmount.toLocaleString('id-ID') : ''}
                  onChange={(e) => setAmountInput(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="160.000"
                  disabled={isSubmitting}
                  className="w-full rounded-lg border border-white/[0.1] bg-[#09090B] py-4 pl-14 pr-4 font-mono text-3xl font-semibold tracking-tight tabular-nums text-[#FAFAFA] outline-none transition-colors placeholder:text-[#3F3F46] focus:border-[#10B981] disabled:opacity-50"
                />
              )}
            </div>

            {/* Compact Monospace Presets */}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {currency === 'USDC'
                ? PRESET_AMOUNTS_USDC.map((presetUsdc) => {
                    const isSelected = Math.abs(numericUsdcAmount - presetUsdc) < 1e-6;
                    return (
                      <button
                        key={presetUsdc}
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setAmountInput(String(presetUsdc))}
                        className={`rounded-md border px-3 py-1.5 font-mono text-xs tabular-nums transition-colors ${
                          isSelected
                            ? 'border-[#10B981] bg-[#10B981] font-semibold text-[#09090B]'
                            : 'border-white/[0.08] bg-[#09090B] text-[#A1A1AA] hover:border-white/20 hover:text-[#FAFAFA]'
                        }`}
                      >
                        ${presetUsdc} USDC
                      </button>
                    );
                  })
                : PRESET_AMOUNTS_IDR.map((presetIdr) => {
                    const isSelected = effectiveIdrAmount === presetIdr;
                    return (
                      <button
                        key={presetIdr}
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setAmountInput(String(presetIdr))}
                        className={`rounded-md border px-3 py-1.5 font-mono text-xs tabular-nums transition-colors ${
                          isSelected
                            ? 'border-[#FAFAFA] bg-[#FAFAFA] font-semibold text-[#09090B]'
                            : 'border-white/[0.08] bg-[#09090B] text-[#A1A1AA] hover:border-white/20 hover:text-[#FAFAFA]'
                        }`}
                      >
                        {formatIDR(presetIdr, false)}
                      </button>
                    );
                  })}
            </div>

            {/* Live USDC -> IDRX Conversion Telemetry Strip */}
            {currency === 'USDC' && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#10B981]/25 bg-[#10B981]/[0.06] px-3.5 py-2.5 font-mono text-xs">
                <div className="flex items-center gap-2 text-[#E4E4E7]">
                  <span className="text-[#A1A1AA]">Atomic Swap KoraSwapRouter:</span>
                  <span className="font-semibold text-[#10B981]">
                    {formatIDR(effectiveIdrAmount, false)} IDRX
                  </span>
                </div>
                <span className="text-[11px] text-[#71717A]">
                  Min. Diterima (0.5% Guard): {formatIDR(minIdrxAfterSlippage, false)}
                </span>
              </div>
            )}
          </div>

          {/* Stacked Horizontal Allocation Bar + Precision Ledger Breakdown */}
          <div className="mt-6 rounded-lg border border-white/[0.06] bg-[#09090B] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
                Alokasi Atomik On-Chain (IDRX)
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
                  <span className="text-[#E4E4E7]">Tabungan Yield ERC-4626 (sIDRX)</span>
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
            onClick={() => void handleSimulateCustomerPayment()}
            disabled={isSubmitting || effectiveIdrAmount <= 0}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-[#10B981] px-5 py-3.5 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#34D399] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>
                  {currency === 'USDC'
                    ? 'Menjalankan Atomic Swap USDC -> IDRX & Split...'
                    : 'Menjalankan EIP-7702 Gasless Auto-Split...'}
                </span>
              </>
            ) : currency === 'USDC' ? (
              <>
                <span>Simulasikan Turis Bayar</span>
                <span className="font-mono tabular-nums">({formatUSDC(numericUsdcAmount)})</span>
              </>
            ) : (
              <>
                <span>Simulasikan Pelanggan Bayar</span>
                <span className="font-mono tabular-nums">
                  ({formatIDR(effectiveIdrAmount, false)})
                </span>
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
                {lastResult.paymentCurrency === 'USDC'
                  ? 'Atomic USDC -> IDRX Swap'
                  : lastResult.txType === 'eip7702'
                    ? 'Type 0x04 · EIP-7702'
                    : 'Gasless Relayed'}
              </span>
            </div>

            {/* Stage 7 Cross-Currency FX Conversion Details */}
            {lastResult.crossCurrency && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#10B981]/25 bg-[#09090B] px-3.5 py-2.5 font-mono text-xs">
                <div className="flex items-center gap-2 text-[#E4E4E7]">
                  <span className="text-[#71717A]">FX SETTLEMENT:</span>
                  <span className="font-semibold text-[#FAFAFA]">
                    {formatUSDC(lastResult.crossCurrency.amountUSDC)}
                  </span>
                  <ArrowRight className="h-3 w-3 text-[#10B981]" />
                  <span className="font-semibold text-[#10B981]">
                    {formatIDR(lastResult.crossCurrency.grossIDRXOut)}
                  </span>
                </div>
                <span className="text-[11px] text-[#A1A1AA]">
                  Kurs: 1 USDC = {formatIDR(lastResult.crossCurrency.exchangeRateIDR, false)}
                </span>
              </div>
            )}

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
                      Auto-Sweep Kelebihan OpEx &rarr; sIDRX Vault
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
                  {lastResult.paymentCurrency === 'USDC' ? 'Tx Swap & Split' : 'Tx Auto-Split'}
                  <ExternalLink className="h-3 w-3" />
                </a>
                {lastResult.explorerUrls.mintTx && (
                  <a
                    href={lastResult.explorerUrls.mintTx}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#A1A1AA] hover:text-[#FAFAFA] hover:underline"
                  >
                    {lastResult.paymentCurrency === 'USDC' ? 'Tx Faucet USDC' : 'Tx Mint IDRX'}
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
                <div className="min-w-0 pr-2">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                    {currency === 'USDC'
                      ? 'QRIS CROSS-BORDER · TOURIST PAY'
                      : 'QRIS DINAMIS · ID'}
                  </p>
                  <h2 className="mt-0.5 truncate text-sm font-bold tracking-tight text-zinc-950">
                    {displayMerchantName}
                  </h2>
                </div>
                <span className="shrink-0 rounded border border-zinc-300 bg-zinc-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-zinc-700">
                  {currency === 'USDC' ? 'USDC-FX' : 'NMID-KORA'}
                </span>
              </div>

              <div className="mt-4">
                <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                  {currency === 'USDC' ? 'Total Tagihan (USDC)' : 'Total Tagihan'}
                </p>
                <p className="mt-1 font-mono text-3xl font-bold tracking-tight tabular-nums text-zinc-950">
                  {currency === 'USDC'
                    ? formatUSDC(numericUsdcAmount)
                    : formatIDR(effectiveIdrAmount, false)}
                </p>
                {currency === 'USDC' && (
                  <p className="mt-1 font-mono text-[11px] tabular-nums text-emerald-700">
                    Setara {formatIDR(effectiveIdrAmount, false)} · Kurs {formatIDR(effectiveRate, false)}
                  </p>
                )}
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
                <span className="font-medium text-zinc-900">
                  {currency === 'USDC' ? 'USDC -> IDRX (ATOMIC)' : 'BASE SEPOLIA · IDRX'}
                </span>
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
