import { useMemo, useState } from 'react';
import { useBytecode, useReadContract, useReadContracts } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { formatUnits, type Address } from 'viem';
import { Check, Copy, ExternalLink, Pause, Play } from 'lucide-react';
import {
  IDRX_SAVINGS_VAULT_ABI,
  MERCHANT_ACCOUNT_7702_ABI,
} from '../config/abis';
import { getResolvedContracts, getVerifiedContractRegistry } from '../config/contracts';
import { ENV, isConfiguredAddress } from '../config/wagmi';
import { formatIDR, formatUSDC, formatWeiToIDR, shortenAddress } from '../utils/format';

interface LandingOverviewProps {
  merchantAddress: Address;
  relayerCreditLineAddress: Address | null;
  relayerSwapRouterAddress?: Address | null;
  relayerMockUsdcAddress?: Address | null;
  exchangeRateIDR?: number;
  onOpenTerminal: (targetTab?: 'cashier' | 'vault' | 'credit', presetAmountIDR?: number) => void;
}

const HERO_SAMPLES = [
  { label: 'Rp 160.000 IDRX', grossIDR: 160_000, currency: 'IDRX' as const, usdc: 10 },
  { label: '$25.00 USDC', grossIDR: 400_000, currency: 'USDC' as const, usdc: 25 },
  { label: 'Rp 750.000 IDRX', grossIDR: 750_000, currency: 'IDRX' as const, usdc: 46.875 },
  { label: '$50.00 USDC', grossIDR: 800_000, currency: 'USDC' as const, usdc: 50 },
];

const APP_FRAME_LEDGER_ROWS = [
  {
    id: 'FX-849210',
    store: 'Kopi Roastery Ubud',
    method: 'USDC Tourist Pay',
    paidLabel: '$12.50 USDC',
    grossIDR: 200_000,
    repaidIDR: 30_000,
    opexIDR: 34_000,
    savingsIDR: 135_150,
    taxIDR: 850,
    note: 'Potongan cicilan 15% aktif sebelum alokasi 3 brankas',
  },
  {
    id: 'INV-730418',
    store: 'Warung Kopi Nusantara',
    method: 'QRIS Domestik IDRX',
    paidLabel: 'Rp 160.000',
    grossIDR: 160_000,
    repaidIDR: 0,
    opexIDR: 32_000,
    savingsIDR: 127_200,
    taxIDR: 800,
    note: 'Pembagian langsung dalam satu transaksi Type 0x04',
  },
  {
    id: 'FX-619044',
    store: 'Galeri Tenun Seminyak',
    method: 'USDC Tourist Pay',
    paidLabel: '$35.00 USDC',
    grossIDR: 560_000,
    repaidIDR: 0,
    opexIDR: 50_000,
    savingsIDR: 507_200,
    taxIDR: 2_800,
    note: 'Kelebihan kas Rp 62.000 disapu otomatis ke sIDRX',
  },
  {
    id: 'INV-508312',
    store: 'Kedai Roti Kemang',
    method: 'QRIS Domestik IDRX',
    paidLabel: 'Rp 95.000',
    grossIDR: 95_000,
    repaidIDR: 0,
    opexIDR: 19_000,
    savingsIDR: 75_525,
    taxIDR: 475,
    note: 'Biaya gas ditanggung penuh oleh sponsor Relayer',
  },
] as const;

const SLIDER_PRESETS = [250_000, 1_500_000, 5_000_000, 10_000_000];

function computeRecurringSavingsProjection(
  dailyDeposit: number,
  days: number,
  apyPercent: number
): { principal: number; yieldEarned: number; total: number } {
  const principal = dailyDeposit * days;
  const dailyRate = apyPercent / 100 / 365;
  if (dailyRate <= 0 || dailyDeposit <= 0) {
    return { principal, yieldEarned: 0, total: principal };
  }
  let total = 0;
  for (let d = 1; d <= days; d++) {
    total = (total + dailyDeposit) * (1 + dailyRate);
  }
  const yieldEarned = Math.max(0, total - principal);
  return { principal, yieldEarned, total };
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

export function LandingOverview({
  merchantAddress,
  relayerCreditLineAddress,
  relayerSwapRouterAddress = null,
  relayerMockUsdcAddress = null,
  exchangeRateIDR = 16_000,
  onOpenTerminal,
}: LandingOverviewProps) {
  const [dailyOmzetIDR, setDailyOmzetIDR] = useState<number>(1_500_000);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Hero diagram state + WCAG 2.2.2 pause control (motion.md: 32px disc on loops > 5s)
  const [sampleIdx, setSampleIdx] = useState<number>(0);
  const [diagramPaused, setDiagramPaused] = useState<boolean>(false);

  // Interactive App-Frame selected row
  const [selectedRowIdx, setSelectedRowIdx] = useState<number>(0);

  const resolvedContracts = useMemo(
    () =>
      getResolvedContracts(
        relayerCreditLineAddress,
        relayerSwapRouterAddress,
        relayerMockUsdcAddress
      ),
    [relayerCreditLineAddress, relayerSwapRouterAddress, relayerMockUsdcAddress]
  );

  const contractRegistry = useMemo(
    () =>
      getVerifiedContractRegistry(
        relayerCreditLineAddress,
        relayerSwapRouterAddress,
        relayerMockUsdcAddress
      ),
    [relayerCreditLineAddress, relayerSwapRouterAddress, relayerMockUsdcAddress]
  );

  const merchantConfigured = isConfiguredAddress(merchantAddress);

  // Live Base Sepolia Telemetry via Wagmi hooks
  const { data: merchantBytecode } = useBytecode({
    address: merchantAddress,
    chainId: baseSepolia.id,
    query: { enabled: merchantConfigured, refetchInterval: 10_000 },
  });

  const isDelegated7702 = Boolean(
    merchantBytecode &&
      merchantBytecode
        .toLowerCase()
        .startsWith(`0xef0100${resolvedContracts.merchantAccount7702.slice(2).toLowerCase()}`)
  );

  const { data: vaultReads } = useReadContracts({
    contracts: [
      {
        address: resolvedContracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'totalAssets',
        chainId: baseSepolia.id,
      },
      {
        address: resolvedContracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'totalYieldDistributed',
        chainId: baseSepolia.id,
      },
    ],
    query: { refetchInterval: 10_000 },
  });

  const { data: accountingStats } = useReadContract({
    address: merchantAddress,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'getAccountingStats',
    chainId: baseSepolia.id,
    query: { enabled: merchantConfigured && isDelegated7702, refetchInterval: 10_000 },
  });

  const { data: creditProfile } = useReadContract({
    address: resolvedContracts.merchantAccount7702,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'getCreditProfile',
    args: [merchantAddress],
    chainId: baseSepolia.id,
    query: { enabled: merchantConfigured, refetchInterval: 10_000 },
  });

  const vaultTvlWei = (vaultReads?.[0]?.result as bigint | undefined) ?? 0n;
  const merchantVolumeWei =
    creditProfile?.totalVolumeIDR ?? (accountingStats ? accountingStats[0] : 0n);
  const managedVolumeWei = merchantVolumeWei > vaultTvlWei ? merchantVolumeWei : vaultTvlWei;

  const liveCreditScore = useMemo(() => {
    if (creditProfile && Number(creditProfile.creditScore) > 0) {
      return Number(creditProfile.creditScore);
    }
    if (accountingStats && accountingStats[0] > 0n) {
      const volNum = Number(formatUnits(accountingStats[0], 18));
      const base = volNum >= 50_000 ? 150 : Math.floor((volNum * 150) / 50_000);
      const ramp = Math.min(300, Math.floor((volNum * 300) / 1_000_000));
      return Math.min(1000, base + ramp + 50 + 300);
    }
    return 0;
  }, [creditProfile, accountingStats]);

  const activeSample = HERO_SAMPLES[sampleIdx];
  const heroSplit = useMemo(() => {
    const gross =
      activeSample.currency === 'USDC'
        ? activeSample.usdc * exchangeRateIDR
        : activeSample.grossIDR;
    const tax = gross * 0.005;
    const savings = gross * 0.795;
    const opex = gross - tax - savings;
    return { gross, opex, savings, tax };
  }, [activeSample, exchangeRateIDR]);

  const projections = useMemo(() => {
    const dailyOpEx = dailyOmzetIDR * 0.2;
    const dailySavings = dailyOmzetIDR * 0.795;
    const dailyTax = dailyOmzetIDR * 0.005;

    const savings30d = computeRecurringSavingsProjection(
      dailySavings,
      30,
      ENV.estimatedApyPercent
    );
    const savings1y = computeRecurringSavingsProjection(
      dailySavings,
      365,
      ENV.estimatedApyPercent
    );

    return {
      month: {
        opex: dailyOpEx * 30,
        savingsYield: savings30d.yieldEarned,
        savingsTotal: savings30d.total,
        tax: dailyTax * 30,
        creditLimit: dailyOmzetIDR * 30 * 0.3,
      },
      year: {
        opex: dailyOpEx * 365,
        savingsTotal: savings1y.total,
        tax: dailyTax * 365,
        creditLimit: dailyOmzetIDR * 365 * 0.3,
      },
    };
  }, [dailyOmzetIDR]);

  async function handleCopyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard API unavailable
    }
  }

  const openFrameRow = APP_FRAME_LEDGER_ROWS[selectedRowIdx];

  return (
    <div className="w-full">
      {/* =================================================================== */}
      {/* SCREEN 1: HERO SPLIT (100svh · Category + Buyer · 1 Hard Fact)      */}
      {/* =================================================================== */}
      <section className="kora-section kora-section--hero justify-between" aria-labelledby="hero-h">
        <div className="kora-wrap my-auto">
          <div className="kora-grid items-start">
            {/* Left span-5: Plain category headline, 24-word mechanism lead, 2 buttons */}
            <div className="lg:col-span-5">
              <p className="kora-enter-1 mb-4 text-[14px] text-[var(--muted)]">
                Base Sepolia 84532 · 0 ETH biaya gas bagi merchant
              </p>

              <h1 id="hero-h" className="t-h1 kora-enter-1">
                Terminal QRIS dan brankas otomatis untuk UMKM.
              </h1>

              <p className="t-lead kora-enter-2 mt-6">
                Setiap pembayaran QRIS dalam Rupiah atau USDC langsung terbagi dalam satu
                transaksi: 20% kas operasional, 79,5% tabungan berbunga sIDRX, dan 0,5% cadangan
                PPh.
              </p>

              <div className="kora-enter-3 mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <button
                  type="button"
                  onClick={() => onOpenTerminal('cashier')}
                  className="kora-btn kora-btn--primary w-full sm:w-auto"
                >
                  <span>Buka terminal kasir</span>
                  <DrawnArrow />
                </button>

                <a href="#simulator" className="kora-btn kora-btn--secondary w-full sm:w-auto">
                  <span>Hitung proyeksi omzet</span>
                </a>
              </div>
            </div>

            {/* Right span-6 start-7: Live Settlement Lanes Diagram with Pause Disc */}
            <div className="mt-8 lg:col-span-6 lg:col-start-7 lg:mt-0">
              <div
                className={`kora-lit-stage kora-enter-visual p-6 sm:p-7 ${
                  diagramPaused ? 'is-paused' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
                  <div>
                    <p className="t-label">Alur pembagian satu blok</p>
                    <p className="mt-0.5 font-mono text-[18px] font-medium tabular-nums text-[var(--ink)]">
                      {activeSample.currency === 'USDC'
                        ? `${formatUSDC(activeSample.usdc)} = ${formatIDR(heroSplit.gross, false)}`
                        : formatIDR(heroSplit.gross, false)}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSampleIdx((i) => (i + 1) % HERO_SAMPLES.length)}
                    className="kora-btn kora-btn--secondary !min-h-[38px] !px-3.5 text-[14px]"
                  >
                    Ganti nominal contoh
                  </button>
                </div>

                {/* 3-Lane Diagram (diagrams.md: one input, core processor, three parallel lanes) */}
                <div className="py-5">
                  <svg
                    viewBox="0 0 540 216"
                    className="h-auto w-full"
                    role="img"
                    aria-label="Diagram alur satu pembayaran masuk ke tiga brankas EOA"
                  >
                    <path
                      d="M 122 108 L 194 108"
                      stroke="rgba(244,244,246,0.16)"
                      strokeWidth="1.5"
                      fill="none"
                    />
                    <path
                      d="M 334 108 C 362 108, 366 38, 392 38"
                      stroke="rgba(244,244,246,0.16)"
                      strokeWidth="1.5"
                      fill="none"
                    />
                    <path
                      d="M 334 108 L 392 108"
                      stroke="rgba(244,244,246,0.16)"
                      strokeWidth="1.5"
                      fill="none"
                    />
                    <path
                      d="M 334 108 C 362 108, 366 178, 392 178"
                      stroke="rgba(244,244,246,0.16)"
                      strokeWidth="1.5"
                      fill="none"
                    />

                    {/* Single 3.2s Synchronized Pulse Lines */}
                    <path
                      d="M 122 108 L 194 108"
                      stroke="#10B981"
                      strokeWidth="2"
                      fill="none"
                      className="kora-pulse-line"
                    />
                    <path
                      d="M 334 108 C 362 108, 366 38, 392 38"
                      stroke="#F4F4F6"
                      strokeWidth="1.75"
                      fill="none"
                      className="kora-pulse-line"
                    />
                    <path
                      d="M 334 108 L 392 108"
                      stroke="#10B981"
                      strokeWidth="2.2"
                      fill="none"
                      className="kora-pulse-line"
                    />
                    <path
                      d="M 334 108 C 362 108, 366 178, 392 178"
                      stroke="#E5A024"
                      strokeWidth="1.75"
                      fill="none"
                      className="kora-pulse-line"
                    />

                    {/* Input Node */}
                    <rect
                      x="4"
                      y="74"
                      width="118"
                      height="68"
                      rx="8"
                      fill="#131316"
                      stroke="rgba(244,244,246,0.16)"
                    />
                    <text x="16" y="98" fill="#9696A3" fontSize="11" fontFamily="Geist, sans-serif">
                      Tagihan masuk
                    </text>
                    <text
                      x="16"
                      y="122"
                      fill="#F4F4F6"
                      fontSize="13"
                      fontWeight="500"
                      fontFamily="Geist Mono, monospace"
                    >
                      {activeSample.currency === 'USDC'
                        ? `$${activeSample.usdc} USDC`
                        : `Rp ${(activeSample.grossIDR / 1000).toFixed(0)}k`}
                    </text>

                    {/* Core Processor Node */}
                    <rect
                      x="194"
                      y="64"
                      width="140"
                      height="88"
                      rx="8"
                      fill="#131316"
                      stroke="rgba(16,185,129,0.5)"
                    />
                    <text
                      x="264"
                      y="92"
                      textAnchor="middle"
                      fill="#9696A3"
                      fontSize="11"
                      fontFamily="Geist Mono, monospace"
                    >
                      0xef0100 · EOA
                    </text>
                    <text
                      x="264"
                      y="114"
                      textAnchor="middle"
                      fill="#F4F4F6"
                      fontSize="13"
                      fontWeight="500"
                      fontFamily="Geist, sans-serif"
                    >
                      MerchantAccount
                    </text>
                    <text
                      x="264"
                      y="134"
                      textAnchor="middle"
                      fill="#10B981"
                      fontSize="11"
                      fontFamily="Geist Mono, monospace"
                    >
                      {activeSample.currency === 'USDC' ? 'Swap + Split' : 'Atomic Split'}
                    </text>

                    {/* Lane 1: 20% OpEx */}
                    <rect
                      x="392"
                      y="12"
                      width="144"
                      height="52"
                      rx="8"
                      fill="#131316"
                      stroke="rgba(244,244,246,0.14)"
                    />
                    <text x="406" y="33" fill="#9696A3" fontSize="11" fontFamily="Geist, sans-serif">
                      Kas cair · 20%
                    </text>
                    <text
                      x="406"
                      y="52"
                      fill="#F4F4F6"
                      fontSize="12.5"
                      fontWeight="500"
                      fontFamily="Geist Mono, monospace"
                    >
                      {formatIDR(heroSplit.opex, false)}
                    </text>

                    {/* Lane 2: 79.5% sIDRX */}
                    <rect
                      x="392"
                      y="82"
                      width="144"
                      height="52"
                      rx="8"
                      fill="#131316"
                      stroke="rgba(16,185,129,0.45)"
                    />
                    <text x="406" y="103" fill="#10B981" fontSize="11" fontFamily="Geist, sans-serif">
                      Tabungan sIDRX · 79,5%
                    </text>
                    <text
                      x="406"
                      y="122"
                      fill="#F4F4F6"
                      fontSize="12.5"
                      fontWeight="500"
                      fontFamily="Geist Mono, monospace"
                    >
                      {formatIDR(heroSplit.savings, false)}
                    </text>

                    {/* Lane 3: 0.5% PPh */}
                    <rect
                      x="392"
                      y="152"
                      width="144"
                      height="52"
                      rx="8"
                      fill="#131316"
                      stroke="rgba(229,160,36,0.4)"
                    />
                    <text x="406" y="173" fill="#E5A024" fontSize="11" fontFamily="Geist, sans-serif">
                      Escrow PPh · 0,5%
                    </text>
                    <text
                      x="406"
                      y="192"
                      fill="#F4F4F6"
                      fontSize="12.5"
                      fontWeight="500"
                      fontFamily="Geist Mono, monospace"
                    >
                      {formatIDR(heroSplit.tax, false)}
                    </text>
                  </svg>
                </div>

                {/* Bottom row with 32px WCAG Pause Disc (motion.md §Tech budget) */}
                <div className="flex items-center justify-between border-t border-[var(--line)] pt-3.5 pr-10">
                  <span className="text-[13px] text-[var(--muted)]">
                    Kurs router aktif: 1 USDC = {formatIDR(exchangeRateIDR, false)}
                  </span>
                </div>

                <button
                  type="button"
                  aria-label={diagramPaused ? 'Putar animasi alur' : 'Jeda animasi alur'}
                  onClick={() => setDiagramPaused((p) => !p)}
                  className="absolute bottom-4 right-4 flex h-8 w-8 items-center justify-center rounded-full border border-[var(--line-strong)] bg-[var(--g-main)] text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
                >
                  {diagramPaused ? (
                    <Play className="h-3.5 w-3.5" />
                  ) : (
                    <Pause className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Docked Factual Baseline Row (layout-v4.md §3: plain on-chain facts, <= 96px) */}
        <div className="kora-wrap hidden border-t border-[var(--line)] pt-6 sm:block">
          <div className="grid grid-cols-3 gap-6">
            <div>
              <p className="t-label">Volume terverifikasi di Base Sepolia</p>
              <p className="mt-1 font-mono text-[18px] font-medium tabular-nums text-[var(--ink)]">
                {formatWeiToIDR(managedVolumeWei, false)}
              </p>
            </div>
            <div>
              <p className="t-label">Skor kredit arus kas merchant aktif</p>
              <p className="mt-1 font-mono text-[18px] font-medium tabular-nums text-[var(--ink)]">
                {liveCreditScore} / 1000
              </p>
            </div>
            <div>
              <p className="t-label">Status delegasi kode EOA</p>
              <p className="mt-1 font-mono text-[18px] font-medium tabular-nums text-[var(--ink)]">
                {isDelegated7702 ? '0xef0100 aktif' : 'Siap delegasi 1-klik'}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* SCREEN 2: FULL-WIDTH APP-FRAME (sections-library.md §app-frame)     */}
      {/* =================================================================== */}
      <section id="produk" className="kora-section ground-surface" aria-labelledby="produk-h">
        <div className="kora-wrap">
          <div className="kora-grid items-start">
            <div className="lg:col-span-6">
              <h2 id="produk-h" className="t-h2">
                Satu jendela untuk kasir dan tiga brankas.{' '}
                <span className="text-[var(--muted)]">
                  Pelanggan membayar Rupiah atau USDC tanpa saldo ETH di dompet toko.
                </span>
              </h2>
            </div>

            <div className="lg:col-span-5 lg:col-start-8">
              <p className="t-body">
                Pilih transaksi di sebelah kiri untuk memeriksa rincian konversi kurs, potongan
                cicilan otomatis, dan saldo yang mendarat di masing-masing brankas.
              </p>
              <button
                type="button"
                onClick={() => onOpenTerminal('cashier')}
                className="kora-link mt-4"
              >
                <span>Coba transaksi langsung di terminal</span>
                <DrawnArrow />
              </button>
            </div>
          </div>

          {/* One Drawn Window Across .kora-wrap (5fr List Pane | 7fr Open Settlement Pane) */}
          <div
            className="kora-app-frame mt-12"
            role="region"
            aria-label="Pratinjau jendela kasir dan buku besar Kora PayFi"
          >
            {/* Left Pane: Incoming QRIS & Cross-Currency Settlement Stream */}
            <div className="kora-app-pane p-5 sm:p-6">
              <div className="flex items-center justify-between border-b border-[var(--line)] pb-3.5">
                <span className="text-[14px] font-medium text-[var(--ink)]">
                  Transaksi masuk terbaru
                </span>
                <span className="font-mono text-[13px] tabular-nums text-[var(--muted)]">
                  4 penyelesaian
                </span>
              </div>

              <div className="mt-2 divide-y divide-[var(--line)]">
                {APP_FRAME_LEDGER_ROWS.map((row, idx) => {
                  const selected = idx === selectedRowIdx;
                  return (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => setSelectedRowIdx(idx)}
                      className={`flex w-full items-center justify-between gap-3 px-3 py-4 text-left transition-colors ${
                        selected ? 'bg-white/[0.06]' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[16px] font-medium text-[var(--ink)]">
                          {row.store}
                        </p>
                        <p className="mt-0.5 text-[14px] text-[var(--muted)]">
                          {row.id} · {row.method}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono text-[15px] font-medium tabular-nums text-[var(--ink)]">
                          {row.paidLabel}
                        </p>
                        <p className="mt-0.5 font-mono text-[13px] tabular-nums text-[var(--action)]">
                          Selesai
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right Pane: Open Settlement Allocation Inspector */}
            <div className="kora-app-pane p-5 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-4">
                <div>
                  <span className="t-label">{openFrameRow.method}</span>
                  <h3 className="t-card-title mt-0.5">
                    {openFrameRow.store} · {openFrameRow.id}
                  </h3>
                </div>
                <span className="font-mono text-[18px] font-medium tabular-nums text-[var(--ink)]">
                  {formatIDR(openFrameRow.grossIDR, false)}
                </span>
              </div>

              {/* Stacked Proportional Bar */}
              <div className="mt-6 flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--g-main)]">
                {openFrameRow.repaidIDR > 0 && (
                  <div style={{ width: '15%' }} className="h-full bg-[#E5A024]" />
                )}
                <div
                  style={{ width: openFrameRow.repaidIDR > 0 ? '17%' : '20%' }}
                  className="h-full bg-[var(--ink)]"
                />
                <div
                  style={{ width: openFrameRow.repaidIDR > 0 ? '67%' : '79%' }}
                  className="h-full bg-[var(--action)]"
                />
                <div style={{ width: '1%' }} className="h-full bg-[#E5A024]" />
              </div>

              <dl className="kora-rows mt-5">
                {openFrameRow.repaidIDR > 0 && (
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-[16px] text-[var(--c-text)]">
                      Potongan cicilan modal kerja otomatis (15%)
                    </dt>
                    <dd className="font-mono text-[16px] font-medium tabular-nums text-[#E5A024]">
                      -{formatIDR(openFrameRow.repaidIDR, false)}
                    </dd>
                  </div>
                )}
                <div className="flex items-center justify-between py-3">
                  <dt className="text-[16px] text-[var(--c-text)]">
                    Kas operasional cair di EOA (20%)
                  </dt>
                  <dd className="font-mono text-[16px] font-medium tabular-nums text-[var(--ink)]">
                    {formatIDR(openFrameRow.opexIDR, false)}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-3">
                  <dt className="text-[16px] text-[var(--c-text)]">
                    Tabungan berbunga ERC-4626 sIDRX (79,5%)
                  </dt>
                  <dd className="font-mono text-[16px] font-medium tabular-nums text-[var(--action)]">
                    {formatIDR(openFrameRow.savingsIDR, false)}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-3">
                  <dt className="text-[16px] text-[var(--c-text)]">
                    Cadangan pajak PPh Final 30 hari (0,5%)
                  </dt>
                  <dd className="font-mono text-[16px] font-medium tabular-nums text-[#E5A024]">
                    {formatIDR(openFrameRow.taxIDR, false)}
                  </dd>
                </div>
              </dl>

              <p className="mt-4 text-[14px] text-[var(--muted)]">{openFrameRow.note}.</p>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* SCREEN 3: OPEN-GROUND REVENUE SPLIT & YIELD SIMULATOR               */}
      {/* =================================================================== */}
      <section id="simulator" className="kora-section" aria-labelledby="simulator-h">
        <div className="kora-wrap">
          <div className="max-w-3xl">
            <h2 id="simulator-h" className="t-h2">
              Hitung alokasi omzet harian toko Anda.{' '}
              <span className="text-[var(--muted)]">
                 Proyeksi dihitung memakai rasio kontrak 20% kas, 79,5% sIDRX ({ENV.estimatedApyPercent.toFixed(2).replace('.', ',')}% p.a.), dan 0,5% PPh.
              </span>
            </h2>
          </div>

          {/* Open Slider Row (Directly on --g-main, Zero Card Box) */}
          <div className="mt-12 border-t border-[var(--line)] pt-8">
            <div className="flex flex-wrap items-baseline justify-between gap-4">
              <label htmlFor="daily-omzet-slider" className="text-[16px] font-medium text-[var(--ink)]">
                Rata-rata omzet QRIS per hari
              </label>
              <p className="t-stat font-mono text-[var(--ink)]">
                {formatIDR(dailyOmzetIDR, false)}
                <span className="ml-2 font-sans text-[15px] font-normal text-[var(--muted)]">
                  per hari
                </span>
              </p>
            </div>

            <input
              id="daily-omzet-slider"
              type="range"
              min={100_000}
              max={10_000_000}
              step={50_000}
              value={dailyOmzetIDR}
              onChange={(e) => setDailyOmzetIDR(Number(e.target.value))}
              className="kora-slider mt-4 w-full"
            />

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <span className="font-mono text-[13px] tabular-nums text-[var(--muted)]">
                Rp 100.000
              </span>
              <div className="flex flex-wrap gap-2">
                {SLIDER_PRESETS.map((val) => {
                  const active = dailyOmzetIDR === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setDailyOmzetIDR(val)}
                      className={`min-h-[40px] rounded-[var(--r-btn)] px-3.5 font-mono text-[14px] tabular-nums transition-colors ${
                        active
                          ? 'bg-[var(--ink)] font-medium text-[var(--g-main)]'
                          : 'border border-[var(--line-strong)] text-[var(--c-text)] hover:border-[var(--ink)]'
                      }`}
                    >
                      {formatIDR(val, false)}
                    </button>
                  );
                })}
              </div>
              <span className="font-mono text-[13px] tabular-nums text-[var(--muted)]">
                Rp 10.000.000
              </span>
            </div>
          </div>

          {/* 4-Column Hairline Ledger Row */}
          <div className="mt-10 grid grid-cols-1 divide-y divide-[var(--line)] border-y border-[var(--line)] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            <div className="py-6 sm:pr-6">
              <p className="t-label">Kas operasional cair (20%)</p>
              <p className="t-stat mt-3 font-mono text-[var(--ink)]">
                {formatIDR(projections.month.opex, false)}
              </p>
              <p className="mt-2 text-[15px] text-[var(--c-text)]">Akumulasi 30 hari</p>
              <p className="mt-4 font-mono text-[14px] tabular-nums text-[var(--muted)]">
                1 tahun: {formatIDR(projections.year.opex, false)}
              </p>
            </div>

            <div className="py-6 sm:px-6">
              <p className="t-label">Tabungan sIDRX dan bunga (79,5%)</p>
              <p className="t-stat mt-3 font-mono text-[var(--action)]">
                {formatIDR(Math.round(projections.month.savingsTotal), false)}
              </p>
              <p className="mt-2 font-mono text-[15px] tabular-nums text-[var(--c-text)]">
                Termasuk +{formatIDR(Math.round(projections.month.savingsYield), false)} bunga 30 hari
              </p>
              <p className="mt-4 font-mono text-[14px] tabular-nums text-[var(--muted)]">
                1 tahun: {formatIDR(Math.round(projections.year.savingsTotal), false)}
              </p>
            </div>

            <div className="py-6 sm:px-6">
              <p className="t-label">Cadangan PPh Final UMKM (0,5%)</p>
              <p className="t-stat mt-3 font-mono text-[var(--ink)]">
                {formatIDR(projections.month.tax, false)}
              </p>
              <p className="mt-2 text-[15px] text-[var(--c-text)]">Siap setor SPT tiap 30 hari</p>
              <p className="mt-4 font-mono text-[14px] tabular-nums text-[var(--muted)]">
                1 tahun: {formatIDR(projections.year.tax, false)}
              </p>
            </div>

            <div className="py-6 sm:pl-6">
              <p className="t-label">Plafon modal kerja (30% omzet)</p>
              <p className="t-stat mt-3 font-mono text-[var(--ink)]">
                {formatIDR(projections.month.creditLimit, false)}
              </p>
              <p className="mt-2 text-[15px] text-[var(--c-text)]">Tanpa agunan fisik</p>
              <p className="mt-4 font-mono text-[14px] tabular-nums text-[var(--muted)]">
                1 tahun: {formatIDR(projections.year.creditLimit, false)}
              </p>
            </div>
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
            <p className="text-[16px] text-[var(--c-text)]">
              Jalankan simulasi pembayaran sebesar{' '}
              <span className="font-mono font-medium tabular-nums text-[var(--ink)]">
                {formatIDR(dailyOmzetIDR, false)}
              </span>{' '}
              langsung di terminal kasir Base Sepolia.
            </p>
            <button
              type="button"
              onClick={() => onOpenTerminal('cashier', dailyOmzetIDR)}
              className="kora-btn kora-btn--ink"
            >
              <span>Uji nilai ini di kasir</span>
              <DrawnArrow />
            </button>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* SCREEN 4: FEATURES 2x2 OPEN CARDS (Max 2 Boxes Deep · cards.md)     */}
      {/* =================================================================== */}
      <section id="keamanan" className="kora-section ground-surface" aria-labelledby="keamanan-h">
        <div id="arsitektur" className="kora-wrap">
          <div className="max-w-3xl">
            <h2 id="keamanan-h" className="t-h2">
              Empat mekanisme keamanan di level kontrak.{' '}
              <span className="text-[var(--muted)]">
                Dana tidak pernah singgah di dompet Relayer atau perantara kustodial.
              </span>
            </h2>
          </div>

          {/* 2x2 Open Cards (.card--open: words on ground, 1 lit UI fragment panel below) */}
          <div className="kora-grid mt-12 gap-y-12">
            {/* Feature 1 */}
            <article className="flex flex-col justify-between lg:col-span-6">
              <div>
                <h3 className="t-card-title">Delegasikan EOA tanpa pindah alamat dompet</h3>
                <p className="t-body mt-2">
                  Alamat EOA toko tetap sama. Seluruh data akuntansi disimpan di slot terisolasi
                  ERC-7201 sehingga bebas benturan memori.
                </p>
              </div>

              <div className="kora-lit-stage kora-stage-fade-b mt-6 h-[220px] p-6">
                <div className="rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[#131418] p-4 font-mono text-[13px] tabular-nums">
                  <div className="flex items-center justify-between text-[var(--muted)]">
                    <span>Bytecode EOA</span>
                    <span className="text-[var(--action)]">Type 0x04 aktif</span>
                  </div>
                  <p className="mt-2 truncate text-[14px] text-[var(--ink)]">
                    0xef0100{resolvedContracts.merchantAccount7702.slice(2, 26)}...
                  </p>
                  <div className="mt-3 border-t border-[var(--line)] pt-3 text-[var(--c-text)]">
                    <div className="flex justify-between">
                      <span>ERC-7201 slot</span>
                      <span>0xed08...ce9700</span>
                    </div>
                    <div className="mt-1.5 flex justify-between">
                      <span>Izin Relayer</span>
                      <span>Hanya pembagian masuk</span>
                    </div>
                  </div>
                </div>
              </div>
            </article>

            {/* Feature 2 */}
            <article className="flex flex-col justify-between lg:col-span-6">
              <div>
                <h3 className="t-card-title">Terima pembayaran USDC turis menjadi IDRX</h3>
                <p className="t-body mt-2">
                  KoraSwapRouter menukar tagihan USDC 6 desimal ke IDRX 18 desimal dengan batas
                  slippage 0,5% dan membagi hasilnya dalam satu blok.
                </p>
              </div>

              <div className="kora-lit-stage kora-stage-fade-b mt-6 h-[220px] p-6">
                <div className="rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[#131418] p-4 font-mono text-[13px] tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--muted)]">Tagihan pelanggan</span>
                    <span className="text-[15px] font-medium text-[var(--ink)]">$10.00 USDC</span>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between border-t border-[var(--line)] pt-2.5">
                    <span className="text-[var(--muted)]">Hasil konversi router</span>
                    <span className="text-[15px] font-medium text-[var(--action)]">
                      {formatIDR(10 * exchangeRateIDR, false)} IDRX
                    </span>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between border-t border-[var(--line)] pt-2.5 text-[var(--muted)]">
                    <span>Batas minimum diterima</span>
                    <span>{formatIDR(10 * exchangeRateIDR * 0.995, false)}</span>
                  </div>
                </div>
              </div>
            </article>

            {/* Feature 3 */}
            <article className="flex flex-col justify-between lg:col-span-6">
              <div>
                <h3 className="t-card-title">Sapu kelebihan kas ke tabungan berbunga</h3>
                <p className="t-body mt-2">
                  Tetapkan plafon kas cair harian sesuai kebutuhan belanja toko. Porsi 20% di atas
                  plafon langsung dialihkan ke brankas ERC-4626 sIDRX.
                </p>
              </div>

              <div className="kora-lit-stage kora-stage-fade-b mt-6 h-[220px] p-6">
                <div className="rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[#131418] p-4">
                  <div className="flex items-center justify-between font-mono text-[13px] tabular-nums">
                    <span className="text-[var(--muted)]">Plafon kas cair toko</span>
                    <span className="text-[var(--ink)]">Rp 100.000 (100% terisi)</span>
                  </div>
                  <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--g-main)]">
                    <div className="h-full w-full bg-[var(--action)]" />
                  </div>
                  <div className="mt-3.5 flex items-center justify-between border-t border-[var(--line)] pt-3 font-mono text-[13px] tabular-nums">
                    <span className="text-[var(--c-text)]">Alokasi kas berikutnya</span>
                    <span className="text-[var(--action)]">Disapu ke sIDRX Vault</span>
                  </div>
                </div>
              </div>
            </article>

            {/* Feature 4 */}
            <article className="flex flex-col justify-between lg:col-span-6">
              <div>
                <h3 className="t-card-title">Cairkan modal kerja dari histori omzet QRIS</h3>
                <p className="t-body mt-2">
                  Skor kredit 0 sampai 1000 dihitung langsung dari volume transaksi dan kepatuhan
                  PPh. Pinjaman aktif dicicil otomatis 15% tiap pembayaran masuk.
                </p>
              </div>

              <div className="kora-lit-stage kora-stage-fade-b mt-6 h-[220px] p-6">
                <div className="rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[#131418] p-4 font-mono text-[13px] tabular-nums">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[var(--muted)]">Skor kredit arus kas</span>
                    <span className="text-[18px] font-medium text-[var(--action)]">650 / 1000</span>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[var(--line)] pt-2.5 text-[var(--c-text)]">
                    <span>Plafon terbuka (30% omzet)</span>
                    <span>Rp 150.000</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[var(--muted)]">
                    <span>Biaya fasilitas tetap</span>
                    <span>2,0% tanpa bunga majemuk</span>
                  </div>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* SCREEN 5: CALM BACK-THIRD CONTRACT REGISTRY (.kora-rows on Ground)  */}
      {/* =================================================================== */}
      <section id="kontrak" className="kora-section" aria-labelledby="kontrak-h">
        <div className="kora-wrap">
          <div className="max-w-3xl">
            <h2 id="kontrak-h" className="t-h2">
              Kontrak pintar terverifikasi di Base Sepolia.{' '}
              <span className="text-[var(--muted)]">
                Setiap alamat kontrak publik dapat diperiksa langsung pada penjelajah blok 84532.
              </span>
            </h2>
          </div>

          <div className="mt-12 border-t border-[var(--line)]">
            <ul className="kora-rows">
              {contractRegistry.map((item) => (
                <li
                  key={item.id}
                  className="grid grid-cols-1 items-center gap-4 py-5 md:grid-cols-12"
                >
                  <div className="md:col-span-3">
                    <p className="font-mono text-[16px] font-medium text-[var(--ink)]">
                      {item.name}
                    </p>
                    <p className="mt-0.5 text-[13px] text-[var(--muted)]">{item.standard}</p>
                  </div>

                  <div className="md:col-span-5">
                    <p className="text-[16px] leading-[1.55] text-[var(--c-text)]">{item.role}</p>
                  </div>

                  <div className="flex items-center gap-2 md:col-span-4 md:justify-end">
                    {item.address && item.explorerUrl ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(item.id, item.address!)}
                          aria-label={`Salin alamat ${item.name}`}
                          className="kora-btn kora-btn--secondary !min-h-[40px] !px-3.5 font-mono text-[13px] tabular-nums"
                        >
                          <span>{shortenAddress(item.address, 6)}</span>
                          {copiedId === item.id ? (
                            <Check className="h-3.5 w-3.5 text-[var(--action)]" />
                          ) : (
                            <Copy className="h-3.5 w-3.5 text-[var(--muted)]" />
                          )}
                        </button>
                        <a
                          href={item.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Buka ${item.name} di BaseScan`}
                          className="kora-btn kora-btn--secondary !min-h-[40px] !px-0 w-[40px]"
                        >
                          <ExternalLink className="h-4 w-4" />
                        </a>
                      </>
                    ) : (
                      <span className="text-[14px] text-[var(--muted)]">Menunggu deployment</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* SCREEN 6: CLOSING CTA + DIRECTORY FOOTER (footer.closing)           */}
      {/* =================================================================== */}
      <footer className="kora-section ground-inverse justify-between border-t border-[var(--line)]">
        {/* Row 1: close-type (h2 + factual line + full-width .kora-btn--xl) */}
        <div className="kora-wrap">
          <h2 className="t-h2 max-w-2xl">
            Siapkan kasir QRIS on-chain toko Anda dalam satu klik.
          </h2>
          <p className="mt-3 text-[16px] text-[var(--muted)]">
            Buat akun EOA kasir 0 ETH atau hubungkan dompet Anda di jaringan Base Sepolia.
          </p>

          <div className="mt-8">
            <button
              type="button"
              onClick={() => onOpenTerminal('cashier')}
              className="kora-btn kora-btn--primary kora-btn--xl"
            >
              <span>Buka terminal kasir</span>
              <svg
                className="m-arrow !h-6 !w-6"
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
            </button>
          </div>
        </div>

        {/* Row 2: Directory Columns + Factual Legal Row (system.md §Footer) */}
        <div className="kora-wrap mt-20 border-t border-[var(--line)] pt-12">
          <div className="kora-grid gap-y-8">
            <div className="lg:col-span-5">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--ink)] text-[15px] font-semibold leading-none text-[var(--g-main)]">
                  K
                </span>
                <span className="text-[20px] font-medium tracking-[-0.025em] text-[var(--ink)]">
                  Kora PayFi
                </span>
              </div>
              <p className="mt-3 max-w-sm text-[16px] text-[var(--muted)]">
                Infrastruktur kasir QRIS dan brankas otomatis non-kustodial di Base Sepolia.
              </p>
            </div>

            <div className="sm:col-span-4 lg:col-span-2 lg:col-start-7">
              <h3 className="t-label">Halaman</h3>
              <ul className="mt-3 space-y-2.5 text-[15px]">
                <li>
                  <a href="#produk" className="text-[var(--c-text)] hover:text-[var(--ink)]">
                    Produk
                  </a>
                </li>
                <li>
                  <a href="#simulator" className="text-[var(--c-text)] hover:text-[var(--ink)]">
                    Simulator
                  </a>
                </li>
                <li>
                  <a href="#keamanan" className="text-[var(--c-text)] hover:text-[var(--ink)]">
                    Keamanan
                  </a>
                </li>
                <li>
                  <a href="#kontrak" className="text-[var(--c-text)] hover:text-[var(--ink)]">
                    Kontrak
                  </a>
                </li>
              </ul>
            </div>

            <div className="sm:col-span-4 lg:col-span-2">
              <h3 className="t-label">Modul terminal</h3>
              <ul className="mt-3 space-y-2.5 text-[15px]">
                <li>
                  <button
                    type="button"
                    onClick={() => onOpenTerminal('cashier')}
                    className="text-left text-[var(--c-text)] hover:text-[var(--ink)]"
                  >
                    Kasir QRIS
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => onOpenTerminal('vault')}
                    className="text-left text-[var(--c-text)] hover:text-[var(--ink)]"
                  >
                    Brankas Treasury
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => onOpenTerminal('credit')}
                    className="text-left text-[var(--c-text)] hover:text-[var(--ink)]"
                  >
                    Modal Kerja
                  </button>
                </li>
              </ul>
            </div>

            <div className="sm:col-span-4 lg:col-span-3">
              <h3 className="t-label">Kode sumber</h3>
              <ul className="mt-3 space-y-2.5 text-[15px]">
                <li>
                  <a
                    href="https://github.com/nalatif7114/meris-protocol"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-[var(--c-text)] hover:text-[var(--ink)]"
                  >
                    <span>Repositori GitHub</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </li>
                <li className="font-mono text-[14px] tabular-nums text-[var(--muted)]">
                  Chain ID 84532 · Base Sepolia
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-12 flex flex-col justify-between gap-3 border-t border-[var(--line)] pt-6 text-[14px] text-[var(--muted)] sm:flex-row">
            <span>© 2026 Meris Protocol · Kora PayFi</span>
            <span>EIP-7702 · ERC-4626 · ERC-7201 · EIP-2612 · EIP-1153</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
