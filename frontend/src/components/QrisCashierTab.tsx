import { useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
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

function DrawnArrow() {
  return (
    <svg
      className="m-arrow"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8h10" />
      <path d="M9 4l4 4-4 4" />
    </svg>
  );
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
          ? 'Masukkan nominal pembayaran USDC lebih dari $0.00.'
          : 'Masukkan nominal tagihan Rupiah lebih dari Rp 0.'
      );
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setLastResult(null);

    const isUsdcMode = currency === 'USDC';
    setStatusMessage(
      isUsdcMode
        ? 'Menjalankan faucet USDC, konversi KoraSwapRouter, dan pembagian 3 brankas...'
        : 'Mencetak IDRX dan mengirim transaksi pembagian EIP-7702 via Relayer...'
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
              ? 'Gagal memproses pembayaran lintas mata uang USDC di Relayer.'
              : 'Gagal memproses simulasi pembayaran QRIS di Relayer.')
        );
      }

      setStatusMessage(null);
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
  const displayMerchantName = merchantLabel || 'Warung Kopi Nusantara';

  return (
    <div className="kora-grid items-start gap-y-12">
      {/* =================================================================== */}
      {/* LEFT 7 COLUMNS: OPEN CASHIER WORKSPACE (Zero Nested Box Clutter)    */}
      {/* =================================================================== */}
      <div className="space-y-10 lg:col-span-7">
        {/* Heading & Quick Cashier Switch */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--line)] pb-6">
          <div>
            <h1 className="t-h3">Kasir QRIS dinamis</h1>
            <p className="mt-1.5 text-[16px] text-[var(--muted)]">
              Terima pembayaran domestik IDRX atau USDC turis dengan biaya gas 0 ETH.
            </p>
          </div>

          {onOpenOnboarding && (
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="kora-btn kora-btn--secondary !px-4 text-[14px]"
            >
              <Plus className="h-4 w-4" />
              <span>Ganti atau buat kasir</span>
            </button>
          )}
        </div>

        {/* Stage 7 Currency Switcher (44px accessible tablist) */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Mata uang pembayaran pelanggan"
              className="inline-grid grid-cols-2 gap-1 rounded-[var(--r-btn)] border border-[var(--line-strong)] bg-[var(--g-alt)] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={currency === 'IDRX'}
                disabled={isSubmitting}
                onClick={() => handleCurrencyChange('IDRX')}
                className={`min-h-[40px] rounded-[6px] px-4 text-[14px] font-medium transition-colors ${
                  currency === 'IDRX'
                    ? 'bg-[var(--ink)] text-[var(--g-main)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                IDRX domestik (Rp)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={currency === 'USDC'}
                disabled={isSubmitting}
                onClick={() => handleCurrencyChange('USDC')}
                className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-[6px] px-4 text-[14px] font-medium transition-colors ${
                  currency === 'USDC'
                    ? 'bg-[var(--action)] text-[var(--action-ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Globe className="h-4 w-4" />
                <span>USDC Tourist Pay</span>
              </button>
            </div>

            <span className="font-mono text-[14px] tabular-nums text-[var(--muted)]">
              {currency === 'USDC'
                ? `Kurs router: 1 USDC = ${formatIDR(effectiveRate, false)}`
                : '1 IDRX = Rp 1'}
            </span>
          </div>

          {/* Tagihan Input Field */}
          <div className="mt-6">
            <label htmlFor="qris-amount" className="kora-field-label">
              {currency === 'USDC'
                ? 'Nominal tagihan pelanggan (USDC)'
                : 'Nominal tagihan pelanggan (Rupiah)'}
            </label>

            <div className="relative">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-mono text-[20px] text-[var(--muted)]">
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
                    className="kora-input !min-h-[60px] !pl-11 !pr-20 font-mono !text-[28px] font-medium tabular-nums"
                  />
                  <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 font-mono text-[14px] font-medium text-[var(--muted)]">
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
                  className="kora-input !min-h-[60px] !pl-14 font-mono !text-[28px] font-medium tabular-nums"
                />
              )}
            </div>

            {/* Preset Amount Buttons (40px tap targets) */}
            <div className="mt-3 flex flex-wrap gap-2">
              {currency === 'USDC'
                ? PRESET_AMOUNTS_USDC.map((presetUsdc) => {
                    const isSelected = Math.abs(numericUsdcAmount - presetUsdc) < 1e-6;
                    return (
                      <button
                        key={presetUsdc}
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setAmountInput(String(presetUsdc))}
                        className={`min-h-[40px] rounded-[var(--r-btn)] px-3.5 font-mono text-[14px] tabular-nums transition-colors ${
                          isSelected
                            ? 'bg-[var(--ink)] font-medium text-[var(--g-main)]'
                            : 'border border-[var(--line-strong)] text-[var(--c-text)] hover:border-[var(--ink)]'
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
                        className={`min-h-[40px] rounded-[var(--r-btn)] px-3.5 font-mono text-[14px] tabular-nums transition-colors ${
                          isSelected
                            ? 'bg-[var(--ink)] font-medium text-[var(--g-main)]'
                            : 'border border-[var(--line-strong)] text-[var(--c-text)] hover:border-[var(--ink)]'
                        }`}
                      >
                        {formatIDR(presetIdr, false)}
                      </button>
                    );
                  })}
            </div>

            {currency === 'USDC' && (
              <p className="mt-3 text-[14px] text-[var(--c-text)]">
                Konversi otomatis KoraSwapRouter:{' '}
                <span className="font-mono font-medium tabular-nums text-[var(--action)]">
                  {formatIDR(effectiveIdrAmount, false)} IDRX
                </span>{' '}
                <span className="text-[var(--muted)]">
                  (batas minimum diterima {formatIDR(minIdrxAfterSlippage, false)}, toleransi 0,5%)
                </span>
              </p>
            )}
          </div>
        </div>

        {/* Open Allocation Ledger (.kora-rows directly on ground, zero box-in-box) */}
        <div className="border-t border-[var(--line)] pt-6">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-medium text-[var(--ink)]">
              Rincian pembagian otomatis ke tiga brankas
            </h2>
            <span className="font-mono text-[13px] tabular-nums text-[var(--muted)]">
              2000 + 7950 + 50 = 10.000 bps
            </span>
          </div>

          <div className="mt-4 flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--g-alt)]">
            <div
              style={{ width: hasAmount ? '20%' : '0%' }}
              className="h-full bg-[var(--ink)] transition-all duration-300"
            />
            <div
              style={{ width: hasAmount ? '78.5%' : '0%' }}
              className="h-full border-l border-[var(--g-main)] bg-[var(--action)] transition-all duration-300"
            />
            <div
              style={{ width: hasAmount ? '1.5%' : '0%' }}
              className="h-full border-l border-[var(--g-main)] bg-[#E5A024] transition-all duration-300"
            />
          </div>

          <dl className="kora-rows mt-4">
            <div className="flex items-center justify-between py-3.5">
              <dt className="flex items-center gap-2.5 text-[16px] text-[var(--c-text)]">
                <span className="h-2.5 w-2.5 rounded-[2px] bg-[var(--ink)]" />
                <span>Kas operasional cair di EOA (20%)</span>
              </dt>
              <dd className="font-mono text-[16px] font-medium tabular-nums text-[var(--ink)]">
                {formatIDR(previewSplit.operational)}
              </dd>
            </div>

            <div className="flex items-center justify-between py-3.5">
              <dt className="flex items-center gap-2.5 text-[16px] text-[var(--c-text)]">
                <span className="h-2.5 w-2.5 rounded-[2px] bg-[var(--action)]" />
                <span>Tabungan berbunga ERC-4626 sIDRX (79,5%)</span>
              </dt>
              <dd className="font-mono text-[16px] font-medium tabular-nums text-[var(--action)]">
                {formatIDR(previewSplit.savings)}
              </dd>
            </div>

            <div className="flex items-center justify-between py-3.5">
              <dt className="flex items-center gap-2.5 text-[16px] text-[var(--c-text)]">
                <span className="h-2.5 w-2.5 rounded-[2px] bg-[#E5A024]" />
                <span>Cadangan pajak PPh Final 30 hari (0,5%)</span>
              </dt>
              <dd className="font-mono text-[16px] font-medium tabular-nums text-[#E5A024]">
                {formatIDR(previewSplit.tax)}
              </dd>
            </div>
          </dl>

          <div className="mt-6">
            <button
              type="button"
              onClick={() => void handleSimulateCustomerPayment()}
              disabled={isSubmitting || effectiveIdrAmount <= 0}
              className="kora-btn kora-btn--primary !min-h-[48px] w-full text-[16px]"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>
                    {currency === 'USDC'
                      ? 'Menjalankan konversi USDC dan pembagian brankas...'
                      : 'Menjalankan pembagian otomatis EIP-7702...'}
                  </span>
                </>
              ) : currency === 'USDC' ? (
                <>
                  <span>Simulasikan turis bayar {formatUSDC(numericUsdcAmount)}</span>
                  <DrawnArrow />
                </>
              ) : (
                <>
                  <span>Simulasikan pelanggan bayar {formatIDR(effectiveIdrAmount, false)}</span>
                  <DrawnArrow />
                </>
              )}
            </button>

            {statusMessage && isSubmitting && (
              <p
                role="status"
                className="mt-3 flex items-center gap-2.5 text-[14px] text-[var(--c-text)]"
              >
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--action)]" />
                <span>{statusMessage}</span>
              </p>
            )}

            {errorMessage && (
              <p
                role="alert"
                className="mt-3 flex items-start gap-2.5 text-[14px] text-rose-300"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{errorMessage}</span>
              </p>
            )}
          </div>
        </div>

        {/* Confirmed On-Chain Settlement Panel (Single Surface Panel, Ruled Rows Inside) */}
        {lastResult && (
          <section className="kora-panel p-6 sm:p-7" aria-label="Bukti penyelesaian transaksi">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-4">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-5 w-5 text-[var(--action)]" />
                <h2 className="t-card-title">Pembayaran tercatat di Base Sepolia</h2>
              </div>
              <span className="t-label text-[var(--action)]">
                {lastResult.paymentCurrency === 'USDC'
                  ? 'Konversi atomik USDC ke IDRX'
                  : lastResult.txType === 'eip7702'
                    ? 'Transaksi Type 0x04 EIP-7702'
                    : 'Sesi Relayer terotorisasi'}
              </span>
            </div>

            <dl className="kora-rows mt-3">
              {lastResult.crossCurrency && (
                <div className="flex flex-wrap items-center justify-between gap-2 py-3.5">
                  <dt className="text-[16px] text-[var(--c-text)]">
                    Konversi kurs ({formatUSDC(lastResult.crossCurrency.amountUSDC)} pada{' '}
                    {formatIDR(lastResult.crossCurrency.exchangeRateIDR, false)})
                  </dt>
                  <dd className="font-mono text-[16px] font-medium tabular-nums text-[var(--ink)]">
                    {formatIDR(lastResult.crossCurrency.grossIDRXOut)}
                  </dd>
                </div>
              )}

              {Number(lastResult.breakdown.repaidAmountIDR ?? 0) > 0 && (
                <div className="flex items-center justify-between py-3.5">
                  <dt className="text-[16px] text-[var(--c-text)]">
                    Potongan cicilan modal kerja otomatis (15%)
                  </dt>
                  <dd className="font-mono text-[16px] font-medium tabular-nums text-[#E5A024]">
                    -{formatIDR(lastResult.breakdown.repaidAmountIDR ?? '0')}
                  </dd>
                </div>
              )}

              <div className="flex items-center justify-between py-3.5">
                <dt className="text-[16px] text-[var(--c-text)]">Kas operasional cair (20%)</dt>
                <dd className="font-mono text-[16px] font-medium tabular-nums text-[var(--ink)]">
                  {formatIDR(lastResult.breakdown.operationalIDR)}
                </dd>
              </div>

              <div className="flex items-center justify-between py-3.5">
                <dt className="text-[16px] text-[var(--c-text)]">
                  Tabungan berbunga sIDRX
                  {Number(lastResult.breakdown.sweptToVaultIDR ?? 0) > 0
                    ? ` (termasuk sapuan kelebihan kas ${formatIDR(lastResult.breakdown.sweptToVaultIDR ?? '0', false)})`
                    : ''}
                </dt>
                <dd className="font-mono text-[16px] font-medium tabular-nums text-[var(--action)]">
                  {formatIDR(lastResult.breakdown.savingsYieldIDR)}
                </dd>
              </div>

              <div className="flex items-center justify-between py-3.5">
                <dt className="text-[16px] text-[var(--c-text)]">Cadangan pajak PPh (0,5%)</dt>
                <dd className="font-mono text-[16px] font-medium tabular-nums text-[#E5A024]">
                  {formatIDR(lastResult.breakdown.taxPPhIDR)}
                </dd>
              </div>
            </dl>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-5">
                <a
                  href={lastResult.explorerUrls.splitTx}
                  target="_blank"
                  rel="noreferrer"
                  className="kora-link"
                >
                  <span>
                    {lastResult.paymentCurrency === 'USDC'
                      ? 'Lihat transaksi swap dan split'
                      : 'Lihat transaksi split'}
                  </span>
                  <ExternalLink className="h-4 w-4" />
                </a>
                {lastResult.explorerUrls.mintTx && (
                  <a
                    href={lastResult.explorerUrls.mintTx}
                    target="_blank"
                    rel="noreferrer"
                    className="kora-link text-[var(--muted)]"
                  >
                    <span>
                      {lastResult.paymentCurrency === 'USDC'
                        ? 'Transaksi faucet USDC'
                        : 'Transaksi cetak IDRX'}
                    </span>
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}
              </div>

              <button
                type="button"
                onClick={onSwitchToVault}
                className="kora-btn kora-btn--secondary"
              >
                <span>Periksa saldo brankas</span>
                <DrawnArrow />
              </button>
            </div>
          </section>
        )}
      </div>

      {/* =================================================================== */}
      {/* RIGHT 5 COLUMNS: PHYSICAL PAPER QRIS STANDEE (1 Clean Card)         */}
      {/* =================================================================== */}
      <div className="lg:col-span-5">
        <div className="overflow-hidden rounded-[var(--r-lg)] border border-white/[0.12] bg-[#F7F7F5] text-[#111114]">
          {/* Paper Standee Header */}
          <div className="px-6 pb-4 pt-6">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 pb-4">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-zinc-500">
                  {currency === 'USDC' ? 'QRIS Lintas Negara · USDC' : 'QRIS Dinamis Nasional'}
                </p>
                <h2 className="mt-0.5 truncate text-[18px] font-medium tracking-[-0.015em] text-zinc-950">
                  {displayMerchantName}
                </h2>
              </div>
              <span className="shrink-0 rounded-[6px] border border-zinc-300 bg-white px-2.5 py-1 font-mono text-[13px] tabular-nums text-zinc-700">
                {invoiceId}
              </span>
            </div>

            <div className="mt-5 text-center">
              <p className="text-[13px] font-medium text-zinc-500">Total tagihan pelanggan</p>
              <p className="mt-1 font-mono text-[32px] font-medium tracking-[-0.03em] tabular-nums text-zinc-950">
                {currency === 'USDC'
                  ? formatUSDC(numericUsdcAmount)
                  : formatIDR(effectiveIdrAmount, false)}
              </p>
              {currency === 'USDC' && (
                <p className="mt-1 font-mono text-[13px] tabular-nums text-emerald-800">
                  Setara {formatIDR(effectiveIdrAmount, false)} pada kurs {formatIDR(effectiveRate, false)}
                </p>
              )}
            </div>
          </div>

          {/* Scannable QR Viewport */}
          <div className="flex justify-center px-6 pb-6">
            <div className="relative inline-block rounded-[8px] border border-zinc-200 bg-white p-4">
              <span className="pointer-events-none absolute left-2 top-2 h-3 w-3 border-l-2 border-t-2 border-zinc-900" />
              <span className="pointer-events-none absolute right-2 top-2 h-3 w-3 border-r-2 border-t-2 border-zinc-900" />
              <span className="pointer-events-none absolute bottom-2 left-2 h-3 w-3 border-b-2 border-l-2 border-zinc-900" />
              <span className="pointer-events-none absolute bottom-2 right-2 h-3 w-3 border-b-2 border-r-2 border-zinc-900" />

              <QRCodeSVG
                value={qrisPayload}
                size={208}
                level="M"
                bgColor="#FFFFFF"
                fgColor="#0B0B0D"
              />
            </div>
          </div>

          {/* Perforated Divider */}
          <div className="relative flex items-center py-2">
            <span className="absolute -left-2.5 h-5 w-5 rounded-full bg-[var(--g-main)]" />
            <div className="receipt-perforation mx-4 h-px w-full" />
            <span className="absolute -right-2.5 h-5 w-5 rounded-full bg-[var(--g-main)]" />
          </div>

          {/* Receipt Footer Rows */}
          <dl className="divide-y divide-zinc-200/80 px-6 pb-6 pt-2 text-[14px]">
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-zinc-500">Akun EOA penerima</dt>
              <dd className="font-mono tabular-nums text-zinc-900">
                {shortenAddress(merchantAddress, 6)}
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-zinc-500">Jalur penyelesaian</dt>
              <dd className="font-mono text-zinc-900">
                {currency === 'USDC' ? 'KoraSwapRouter ke IDRX' : 'Base Sepolia · IDRX'}
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-zinc-500">Biaya gas kasir</dt>
              <dd className="font-mono font-medium text-emerald-800">Rp 0 (Sponsor Relayer)</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}
