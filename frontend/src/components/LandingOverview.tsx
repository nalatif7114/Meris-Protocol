import { useMemo, useState } from 'react';
import { useBytecode, useReadContract, useReadContracts } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { formatUnits, type Address } from 'viem';
import { ArrowRight, Check, Copy, ExternalLink, Zap } from 'lucide-react';
import {
  IDRX_SAVINGS_VAULT_ABI,
  MERCHANT_ACCOUNT_7702_ABI,
} from '../config/abis';
import { getResolvedContracts, getVerifiedContractRegistry } from '../config/contracts';
import { ENV, isConfiguredAddress } from '../config/wagmi';
import { formatIDR, formatWeiToIDR, shortenAddress } from '../utils/format';

interface LandingOverviewProps {
  merchantAddress: Address;
  relayerCreditLineAddress: Address | null;
  onOpenTerminal: (targetTab?: 'cashier' | 'vault' | 'credit', presetAmountIDR?: number) => void;
}

const HERO_PREVIEW_AMOUNTS = [150_000, 500_000, 1_000_000, 2_500_000];
const SLIDER_PRESETS = [250_000, 1_500_000, 5_000_000, 10_000_000];

const TICKER_ITEMS = [
  'EIP-7702 ACCOUNT DELEGATION',
  'ERC-4626 YIELD VAULT',
  'ERC-7201 NAMESPACED STORAGE',
  'EIP-1153 TRANSIENT GUARD',
  'EIP-2612 GASLESS PERMIT',
  'BASE SEPOLIA 84532',
] as const;

/**
 * Computes compounded recurring daily savings over `days` days at `apyPercent`.
 */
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

function formatCompactIDR(value: number): string {
  if (value >= 1_000_000) {
    const jt = value / 1_000_000;
    return `Rp ${Number.isInteger(jt) ? jt : jt.toFixed(1).replace('.', ',')} Jt`;
  }
  if (value >= 1_000) {
    return `Rp ${Math.round(value / 1_000).toLocaleString('id-ID')} Rb`;
  }
  return formatIDR(value, false);
}

export function LandingOverview({
  merchantAddress,
  relayerCreditLineAddress,
  onOpenTerminal,
}: LandingOverviewProps) {
  const [dailyOmzetIDR, setDailyOmzetIDR] = useState<number>(1_500_000);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Hero Interactive Flow Card state
  const [previewIdx, setPreviewIdx] = useState<number>(0);
  const [burstKey, setBurstKey] = useState<number>(0);
  const [isBurstActive, setIsBurstActive] = useState<boolean>(false);

  const resolvedContracts = useMemo(
    () => getResolvedContracts(relayerCreditLineAddress),
    [relayerCreditLineAddress]
  );

  const contractRegistry = useMemo(
    () => getVerifiedContractRegistry(relayerCreditLineAddress),
    [relayerCreditLineAddress]
  );

  const merchantConfigured = isConfiguredAddress(merchantAddress);

  // Live Base Sepolia Telemetry via existing Wagmi hooks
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
  const merchantVolumeWei = creditProfile?.totalVolumeIDR ?? (accountingStats ? accountingStats[0] : 0n);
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

  // Hero Flow Card active preview numbers
  const previewGross = HERO_PREVIEW_AMOUNTS[previewIdx];
  const previewSplits = useMemo(() => {
    const opex = previewGross * 0.2;
    const savings = previewGross * 0.795;
    const tax = previewGross * 0.005;
    return { opex, savings, tax };
  }, [previewGross]);

  function handleTriggerPreviewSplit() {
    setPreviewIdx((prev) => (prev + 1) % HERO_PREVIEW_AMOUNTS.length);
    setBurstKey((k) => k + 1);
    setIsBurstActive(true);
    setTimeout(() => setIsBurstActive(false), 1400);
  }

  // Interactive 30-Day & 1-Year Projections
  const projections = useMemo(() => {
    const dailyOpEx = dailyOmzetIDR * 0.2;
    const dailySavings = dailyOmzetIDR * 0.795;
    const dailyTax = dailyOmzetIDR * 0.005;

    const savings30d = computeRecurringSavingsProjection(dailySavings, 30, ENV.estimatedApyPercent);
    const savings1y = computeRecurringSavingsProjection(dailySavings, 365, ENV.estimatedApyPercent);

    return {
      month: {
        gross: dailyOmzetIDR * 30,
        opex: dailyOpEx * 30,
        savingsPrincipal: savings30d.principal,
        savingsYield: savings30d.yieldEarned,
        savingsTotal: savings30d.total,
        tax: dailyTax * 30,
        creditLimit: dailyOmzetIDR * 30 * 0.3,
      },
      year: {
        gross: dailyOmzetIDR * 365,
        opex: dailyOpEx * 365,
        savingsPrincipal: savings1y.principal,
        savingsYield: savings1y.yieldEarned,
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

  return (
    <div className="w-full">
      {/* =================================================================== */}
      {/* 1. KINETIC HERO SECTION (ASYMMETRIC 2-COLUMN SPLIT)                 */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-6xl px-4 pb-16 pt-12 sm:px-6 lg:pb-24 lg:pt-20">
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
          {/* Left Column: High-Impact Typography */}
          <div className="lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.1] bg-[#111113]/90 px-3.5 py-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
              <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[#A1A1AA]">
                BASE SEPOLIA · EIP-7702 TYPE 0X04 · ZERO-ETH
              </span>
            </div>

            <h1 className="mt-6 text-4xl font-bold leading-[1.05] tracking-[-0.03em] text-[#FAFAFA] sm:text-5xl lg:text-[54px]">
              Ubah EOA Kasir UMKM Menjadi{' '}
              <span className="text-[#10B981]">Smart Treasury Otomatis.</span>
            </h1>

            <p className="mt-6 max-w-xl text-sm leading-relaxed text-[#A1A1AA] sm:text-base">
              Infrastruktur PayFi non-kustodial yang membelah setiap settlement QRIS secara atomik
              dalam satu transaksi tanpa biaya gas: 20% Operasional Cair, 79,5% Tabungan Berbunga
              ERC-4626 <span className="font-mono font-medium text-[#10B981]">sIDRX</span>, dan 0,5%
              Escrow Pajak PPh Final 30 Hari yang terhubung ke skor kredit arus kas on-chain.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onOpenTerminal('cashier')}
                className="inline-flex items-center gap-2 rounded-lg bg-[#10B981] px-5 py-3 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#34D399]"
              >
                <span>Coba Terminal POS Live</span>
                <ArrowRight className="h-4 w-4" />
              </button>

              <a
                href="#arsitektur"
                className="inline-flex items-center gap-2 rounded-lg border border-white/[0.12] bg-[#111113] px-5 py-3 text-sm font-medium text-[#FAFAFA] transition-colors hover:border-white/25 hover:bg-[#18181B]"
              >
                <span>Lihat Arsitektur</span>
              </a>
            </div>
          </div>

          {/* Right Column: Interactive Live Protocol Flow Card */}
          <div className="lg:col-span-6">
            <div className="overflow-hidden rounded-2xl border border-white/[0.1] bg-[#111113]/95 backdrop-blur-sm">
              {/* Flow Card Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3.5">
                <div className="flex items-center gap-2">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#10B981] opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-[#10B981]" />
                  </span>
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[#A1A1AA]">
                    LIVE SETTLEMENT ROUTER
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleTriggerPreviewSplit}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-1 font-mono text-[11px] font-medium text-[#10B981] transition-colors hover:border-[#10B981]/70 hover:bg-[#10B981]/20"
                >
                  <Zap className="h-3 w-3" />
                  <span>Trigger Preview Split</span>
                </button>
              </div>

              {/* Animated SVG Interactive Topology */}
              <div className="px-3 py-4 sm:px-5 sm:py-5">
                <svg
                  viewBox="0 0 540 220"
                  className="h-auto w-full"
                  role="img"
                  aria-label="Interactive EIP-7702 Atomic Settlement Flow"
                >
                  <defs>
                    <path id="hf-in" d="M 118 110 L 188 110" />
                    <path id="hf-opex" d="M 326 110 C 354 110, 360 40, 388 40" />
                    <path id="hf-yield" d="M 326 110 L 388 110" />
                    <path id="hf-tax" d="M 326 110 C 354 110, 360 180, 388 180" />
                  </defs>

                  {/* Node 1: QRIS Inflow */}
                  <rect
                    x="6"
                    y="72"
                    width="112"
                    height="76"
                    rx="7"
                    fill="#09090B"
                    stroke={isBurstActive ? '#10B981' : 'rgba(255,255,255,0.12)'}
                    strokeWidth="1.1"
                  />
                  <text
                    x="16"
                    y="93"
                    fill="#71717A"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    QRIS INFLOW
                  </text>
                  <text
                    x="16"
                    y="114"
                    fill="#FAFAFA"
                    fontSize="12"
                    fontWeight="700"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatCompactIDR(previewGross)}
                  </text>
                  <text
                    x="16"
                    y="133"
                    fill="#10B981"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    100% IDRX
                  </text>

                  {/* Conduit: Inflow -> Merchant EOA */}
                  <use
                    href="#hf-in"
                    stroke="rgba(255,255,255,0.18)"
                    strokeWidth="1.6"
                    strokeDasharray="4 5"
                    className="animate-dash-flow"
                    fill="none"
                  />
                  <circle r="3" fill="#FAFAFA">
                    <animateMotion dur="1.7s" repeatCount="indefinite">
                      <mpath href="#hf-in" />
                    </animateMotion>
                  </circle>

                  {/* Node 2: Merchant EOA (0xef0100...) */}
                  <rect
                    x="188"
                    y="62"
                    width="138"
                    height="96"
                    rx="8"
                    fill="#09090B"
                    stroke="#10B981"
                    strokeOpacity={isBurstActive ? '0.95' : '0.45'}
                    strokeWidth="1.3"
                  />
                  <text
                    x="257"
                    y="84"
                    textAnchor="middle"
                    fill="#10B981"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    0xef0100... DELEGATED
                  </text>
                  <text
                    x="257"
                    y="105"
                    textAnchor="middle"
                    fill="#FAFAFA"
                    fontSize="12.5"
                    fontWeight="700"
                    fontFamily="Plus Jakarta Sans, sans-serif"
                  >
                    Merchant EOA
                  </text>
                  <text
                    x="257"
                    y="124"
                    textAnchor="middle"
                    fill="#A1A1AA"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    executeAutoSplit()
                  </text>
                  <text
                    x="257"
                    y="142"
                    textAnchor="middle"
                    fill="#71717A"
                    fontSize="8"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    ERC-7201 · 0 ETH GAS
                  </text>

                  {/* Conduits: EOA -> 3 Destinations */}
                  <use
                    href="#hf-opex"
                    stroke="rgba(228,228,231,0.35)"
                    strokeWidth="1.5"
                    strokeDasharray="4 6"
                    className="animate-dash-flow"
                    fill="none"
                  />
                  <use
                    href="#hf-yield"
                    stroke="rgba(16,185,129,0.7)"
                    strokeWidth="2.4"
                    strokeDasharray="4 6"
                    className="animate-dash-flow"
                    fill="none"
                  />
                  <use
                    href="#hf-tax"
                    stroke="rgba(245,158,11,0.55)"
                    strokeWidth="1.4"
                    strokeDasharray="4 6"
                    className="animate-dash-flow"
                    fill="none"
                  />

                  {/* Ambient Continuous Particles */}
                  <circle r="2.6" fill="#FAFAFA">
                    <animateMotion dur="2.1s" repeatCount="indefinite">
                      <mpath href="#hf-opex" />
                    </animateMotion>
                  </circle>
                  <circle r="3.2" fill="#10B981">
                    <animateMotion dur="1.4s" repeatCount="indefinite">
                      <mpath href="#hf-yield" />
                    </animateMotion>
                  </circle>
                  <circle r="2.6" fill="#F59E0B">
                    <animateMotion dur="2.6s" repeatCount="indefinite">
                      <mpath href="#hf-tax" />
                    </animateMotion>
                  </circle>

                  {/* Keyed Burst Particles fired on "Trigger Preview Split" */}
                  {burstKey > 0 && (
                    <g key={burstKey}>
                      <circle r="4" fill="#FAFAFA">
                        <animateMotion dur="0.75s" fill="freeze" repeatCount="1">
                          <mpath href="#hf-in" />
                        </animateMotion>
                      </circle>
                      <circle r="4" fill="#FAFAFA">
                        <animateMotion begin="0.35s" dur="0.75s" fill="freeze" repeatCount="1">
                          <mpath href="#hf-opex" />
                        </animateMotion>
                      </circle>
                      <circle r="4.5" fill="#34D399">
                        <animateMotion begin="0.35s" dur="0.65s" fill="freeze" repeatCount="1">
                          <mpath href="#hf-yield" />
                        </animateMotion>
                      </circle>
                      <circle r="4" fill="#FBBF24">
                        <animateMotion begin="0.35s" dur="0.8s" fill="freeze" repeatCount="1">
                          <mpath href="#hf-tax" />
                        </animateMotion>
                      </circle>
                    </g>
                  )}

                  {/* Destination 1: 20% OpEx */}
                  <rect
                    x="388"
                    y="14"
                    width="146"
                    height="52"
                    rx="6"
                    fill="#09090B"
                    stroke={isBurstActive ? 'rgba(250,250,250,0.4)' : 'rgba(255,255,255,0.1)'}
                    strokeWidth="1"
                  />
                  <text
                    x="400"
                    y="33"
                    fill="#A1A1AA"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    20,0% OPEX CAIR
                  </text>
                  <text
                    x="400"
                    y="53"
                    fill="#FAFAFA"
                    fontSize="12"
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatIDR(previewSplits.opex, false)}
                  </text>

                  {/* Destination 2: 79.5% sIDRX Vault */}
                  <rect
                    x="388"
                    y="84"
                    width="146"
                    height="52"
                    rx="6"
                    fill="#09090B"
                    stroke="#10B981"
                    strokeOpacity={isBurstActive ? '0.95' : '0.45'}
                    strokeWidth="1.1"
                  />
                  <text
                    x="400"
                    y="103"
                    fill="#10B981"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    79,5% sIDRX VAULT
                  </text>
                  <text
                    x="400"
                    y="123"
                    fill="#FAFAFA"
                    fontSize="12"
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatIDR(previewSplits.savings, false)}
                  </text>

                  {/* Destination 3: 0.5% Tax Escrow */}
                  <rect
                    x="388"
                    y="154"
                    width="146"
                    height="52"
                    rx="6"
                    fill="#09090B"
                    stroke="#F59E0B"
                    strokeOpacity={isBurstActive ? '0.9' : '0.4'}
                    strokeWidth="1"
                  />
                  <text
                    x="400"
                    y="173"
                    fill="#F59E0B"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    0,5% TAX ESCROW
                  </text>
                  <text
                    x="400"
                    y="193"
                    fill="#FAFAFA"
                    fontSize="12"
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatIDR(previewSplits.tax, false)}
                  </text>
                </svg>
              </div>

              {/* Live Base Sepolia Telemetry Footer Strip */}
              <div className="grid grid-cols-3 divide-x divide-white/[0.08] border-t border-white/[0.08] bg-[#09090B]/70">
                <div className="px-4 py-3">
                  <p className="font-mono text-[9.5px] uppercase tracking-wider text-[#71717A]">
                    Volume On-Chain
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#FAFAFA] sm:text-sm">
                    {formatWeiToIDR(managedVolumeWei, false)}
                  </p>
                </div>
                <div className="px-4 py-3">
                  <p className="font-mono text-[9.5px] uppercase tracking-wider text-[#71717A]">
                    Skor Kredit
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#10B981] sm:text-sm">
                    {liveCreditScore} / 1000
                  </p>
                </div>
                <div className="px-4 py-3">
                  <p className="font-mono text-[9.5px] uppercase tracking-wider text-[#71717A]">
                    Delegasi EOA
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-semibold text-[#E4E4E7] sm:text-sm">
                    {isDelegated7702 ? '0xef0100... Aktif' : 'Siap Delegasi'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 2. INFINITE PROTOCOL TICKER BAND (SMOOTH CSS MARQUEE)               */}
      {/* =================================================================== */}
      <div className="kora-marquee-wrapper marquee-mask overflow-hidden border-y border-white/[0.08] bg-[#0C0C0E]/90 py-3.5">
        <div className="kora-marquee-track items-center">
          <div className="flex shrink-0 items-center gap-8 pr-8">
            {TICKER_ITEMS.map((label) => (
              <div key={`seg1-${label}`} className="flex shrink-0 items-center gap-8">
                <span className="whitespace-nowrap font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-[#A1A1AA]">
                  {label}
                </span>
                <span className="h-1 w-1 shrink-0 rounded-full bg-[#10B981]" aria-hidden="true" />
              </div>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-8 pr-8" aria-hidden="true">
            {TICKER_ITEMS.map((label) => (
              <div key={`seg2-${label}`} className="flex shrink-0 items-center gap-8">
                <span className="whitespace-nowrap font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-[#A1A1AA]">
                  {label}
                </span>
                <span className="h-1 w-1 shrink-0 rounded-full bg-[#10B981]" aria-hidden="true" />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* 3. INTERACTIVE REVENUE SPLIT & YIELD SIMULATOR (FLAT EDITORIAL)     */}
      {/* =================================================================== */}
      <section id="simulator" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-6">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
              Interactive Treasury Projection
            </p>
            <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#FAFAFA] sm:text-3xl">
              Simulator Alokasi Omzet &amp; Imbal Hasil UMKM
            </h2>
          </div>
          <span className="font-mono text-xs text-[#A1A1AA]">
            Rasio Protokol: <span className="text-[#FAFAFA]">20%</span> /{' '}
            <span className="text-[#10B981]">79,5%</span> /{' '}
            <span className="text-[#F59E0B]">0,5%</span> · Est. APY{' '}
            <span className="text-[#10B981]">
              {ENV.estimatedApyPercent.toFixed(2).replace('.', ',')}% p.a.
            </span>
          </span>
        </div>

        {/* Slider Control Bar */}
        <div className="border-t border-white/[0.08] pt-6">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <label
              htmlFor="daily-omzet-slider"
              className="font-mono text-xs uppercase tracking-wider text-[#A1A1AA]"
            >
              Omzet QRIS Harian Merchant
            </label>
            <div className="font-mono text-3xl font-bold tracking-tight tabular-nums text-[#FAFAFA] sm:text-4xl">
              {formatIDR(dailyOmzetIDR, false)}
              <span className="ml-2 text-xs font-normal text-[#71717A]">/ hari</span>
            </div>
          </div>

          <input
            id="daily-omzet-slider"
            type="range"
            min={100_000}
            max={10_000_000}
            step={50_000}
            value={dailyOmzetIDR}
            onChange={(e) => setDailyOmzetIDR(Number(e.target.value))}
            className="kora-slider mt-5 w-full"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 font-mono text-[11px] tabular-nums text-[#71717A]">
            <span>Rp 100.000</span>
            <div className="flex flex-wrap gap-1.5">
              {SLIDER_PRESETS.map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setDailyOmzetIDR(val)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    dailyOmzetIDR === val
                      ? 'border-[#FAFAFA] bg-[#FAFAFA] font-semibold text-[#09090B]'
                      : 'border-white/[0.08] bg-[#111113] text-[#A1A1AA] hover:border-white/25 hover:text-[#FAFAFA]'
                  }`}
                >
                  {formatIDR(val, false)}
                </button>
              ))}
            </div>
            <span>Rp 10.000.000</span>
          </div>
        </div>

        {/* Flat 4-Column Hairline Projection Matrix (No Nested Boxes) */}
        <div className="mt-8 grid grid-cols-1 divide-y divide-white/[0.08] border-y border-white/[0.08] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
          <div className="group p-5 transition-colors hover:bg-white/[0.02] sm:p-6">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
              <span>Operasional Cair</span>
              <span className="text-[#E4E4E7]">20,0%</span>
            </div>
            <p className="mt-3 font-mono text-2xl font-bold tracking-tight tabular-nums text-[#FAFAFA]">
              {formatIDR(projections.month.opex, false)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#71717A]">Proyeksi 30 Hari</p>
            <div className="mt-4 border-t border-white/[0.06] pt-3 font-mono text-xs tabular-nums text-[#A1A1AA]">
              1 Tahun: <span className="text-[#FAFAFA]">{formatIDR(projections.year.opex, false)}</span>
            </div>
          </div>

          <div className="group p-5 transition-colors hover:bg-white/[0.02] sm:p-6">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
              <span>Tabungan sIDRX + Yield</span>
              <span className="text-[#10B981]">79,5%</span>
            </div>
            <p className="mt-3 font-mono text-2xl font-bold tracking-tight tabular-nums text-[#10B981]">
              {formatIDR(Math.round(projections.month.savingsTotal), false)}
            </p>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-[#10B981]/80">
              +{formatIDR(Math.round(projections.month.savingsYield), false)} yield (30 hr)
            </p>
            <div className="mt-4 border-t border-white/[0.06] pt-3 font-mono text-xs tabular-nums text-[#A1A1AA]">
              1 Tahun:{' '}
              <span className="text-[#10B981]">
                {formatIDR(Math.round(projections.year.savingsTotal), false)}
              </span>
            </div>
          </div>

          <div className="group p-5 transition-colors hover:bg-white/[0.02] sm:p-6">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
              <span>Escrow Pajak PPh</span>
              <span className="text-[#F59E0B]">0,5%</span>
            </div>
            <p className="mt-3 font-mono text-2xl font-bold tracking-tight tabular-nums text-[#F59E0B]">
              {formatIDR(projections.month.tax, false)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#71717A]">Kunci SPT 30 Hari</p>
            <div className="mt-4 border-t border-white/[0.06] pt-3 font-mono text-xs tabular-nums text-[#A1A1AA]">
              1 Tahun: <span className="text-[#F59E0B]">{formatIDR(projections.year.tax, false)}</span>
            </div>
          </div>

          <div className="group p-5 transition-colors hover:bg-white/[0.02] sm:p-6">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
              <span>Plafon Modal Kerja</span>
              <span className="text-[#A1A1AA]">30% VOL</span>
            </div>
            <p className="mt-3 font-mono text-2xl font-bold tracking-tight tabular-nums text-[#FAFAFA]">
              {formatIDR(projections.month.creditLimit, false)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#71717A]">Basis Omzet 30 Hari</p>
            <div className="mt-4 border-t border-white/[0.06] pt-3 font-mono text-xs tabular-nums text-[#A1A1AA]">
              1 Tahun:{' '}
              <span className="text-[#FAFAFA]">{formatIDR(projections.year.creditLimit, false)}</span>
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
          <p className="text-xs text-[#71717A]">
            Uji eksekusi on-chain nominal{' '}
            <span className="font-mono text-[#FAFAFA]">{formatIDR(dailyOmzetIDR, false)}</span>{' '}
            langsung di terminal kasir Base Sepolia tanpa biaya gas.
          </p>
          <button
            type="button"
            onClick={() => onOpenTerminal('cashier', dailyOmzetIDR)}
            className="inline-flex items-center gap-2 rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-2.5 text-xs font-semibold text-[#10B981] transition-colors hover:bg-[#10B981] hover:text-[#09090B]"
          >
            <span>Simulasikan Nominal Ini di Kasir</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 4. ASYMMETRIC BENTO GRID: 4 PROTOCOL PILLARS                        */}
      {/* =================================================================== */}
      <section id="keamanan" className="mx-auto max-w-6xl scroll-mt-20 px-4 pb-20 sm:px-6">
        <div className="mb-8">
          <p className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
            Security &amp; Protocol Pillars
          </p>
          <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#FAFAFA] sm:text-3xl">
            Empat Pilar Arsitektur Meris Protocol
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          {/* Card 1 (Wide - 7 Cols) */}
          <article className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111113] p-6 transition-colors hover:border-[#10B981]/40 sm:p-7 md:col-span-7">
            <div className="bento-spotlight pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            <div className="relative flex h-full flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                    01 // ACCOUNT ABSTRACTION
                  </span>
                  <span className="font-mono text-[10px] text-[#71717A]">
                    0xef0100... · ERC-7201 · EIP-1153
                  </span>
                </div>
                <h3 className="mt-4 text-lg font-semibold tracking-tight text-[#FAFAFA]">
                  EIP-7702 EOA Delegation Tanpa Migrasi Wallet
                </h3>
                <p className="mt-2.5 text-xs leading-relaxed text-[#A1A1AA] sm:text-sm">
                  Merchant mempertahankan alamat EOA standar mereka dengan delegasi kode sementara
                  atau permanen. Seluruh state persisten diisolasi di namespace ERC-7201 sehingga
                  slot root EOA tetap bersih dan bebas tabrakan dengan penjaga reentrancy TSTORE.
                </p>
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-4 border-t border-white/[0.06] pt-4 font-mono text-[11px] text-[#71717A]">
                <span>Slot: 0xed08...9700</span>
                <span>Session Key: Only executeAutoSplit()</span>
              </div>
            </div>
          </article>

          {/* Card 2 (Standard - 5 Cols) */}
          <article className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111113] p-6 transition-colors hover:border-[#10B981]/40 sm:p-7 md:col-span-5">
            <div className="bento-spotlight pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            <div className="relative flex h-full flex-col justify-between">
              <div>
                <span className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                  02 // DETERMINISTIC ROUTING
                </span>
                <h3 className="mt-4 text-lg font-semibold tracking-tight text-[#FAFAFA]">
                  Atomic 3-Way Treasury Split
                </h3>
                <p className="mt-2.5 text-xs leading-relaxed text-[#A1A1AA] sm:text-sm">
                  Pembagian dana terjamin di level smart contract dengan konservasi nilai penuh:
                  operasional tidak tercampur tabungan, dan kewajiban pajak terpisah otomatis sejak
                  detik settlement.
                </p>
              </div>

              <div className="mt-6 pt-4">
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#18181B]">
                  <div className="h-full w-[20%] bg-[#E4E4E7]" />
                  <div className="h-full w-[78.5%] border-l border-[#111113] bg-[#10B981]" />
                  <div className="h-full w-[1.5%] border-l border-[#111113] bg-[#F59E0B]" />
                </div>
                <div className="mt-2.5 flex justify-between font-mono text-[10px] text-[#71717A]">
                  <span>2000 bps OpEx</span>
                  <span>7950 bps sIDRX</span>
                  <span>50 bps PPh</span>
                </div>
              </div>
            </div>
          </article>

          {/* Card 3 (Standard - 5 Cols) */}
          <article className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111113] p-6 transition-colors hover:border-[#10B981]/40 sm:p-7 md:col-span-5">
            <div className="bento-spotlight pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            <div className="relative flex h-full flex-col justify-between">
              <div>
                <span className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                  03 // IDLE LIQUIDITY SWEEP
                </span>
                <h3 className="mt-4 text-lg font-semibold tracking-tight text-[#FAFAFA]">
                  Programmable OpEx Cap &amp; Auto-Sweep
                </h3>
                <p className="mt-2.5 text-xs leading-relaxed text-[#A1A1AA] sm:text-sm">
                  Atur batas maksimum saldo kas operasional harian. Setiap kali saldo cair telah
                  mencapai plafon opexCapIDR, kelebihan porsi 20% otomatis disapu ke brankas
                  berbunga sIDRX.
                </p>
              </div>

              <div className="mt-6 flex items-center justify-between border-t border-white/[0.06] pt-4 font-mono text-[11px]">
                <span className="text-[#71717A]">Otorisasi EIP-712</span>
                <span className="text-[#10B981]">Excess -&gt; sIDRX Vault</span>
              </div>
            </div>
          </article>

          {/* Card 4 (Wide - 7 Cols) */}
          <article className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111113] p-6 transition-colors hover:border-[#10B981]/40 sm:p-7 md:col-span-7">
            <div className="bento-spotlight pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            <div className="relative flex h-full flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                    04 // CASH-FLOW CREDIT LINE
                  </span>
                  <span className="font-mono text-[10px] text-[#F59E0B]">
                    1500 BPS AUTO-REPAY HOOK
                  </span>
                </div>
                <h3 className="mt-4 text-lg font-semibold tracking-tight text-[#FAFAFA]">
                  Skor Kredit Arus Kas On-Chain &amp; Cicilan Otomatis 15%
                </h3>
                <p className="mt-2.5 text-xs leading-relaxed text-[#A1A1AA] sm:text-sm">
                  Akses modal kerja tanpa agunan fisik berdasarkan skor kredit 0 sampai 1000 yang
                  dihitung langsung dari omzet QRIS terverifikasi dan kepatuhan PPh 0,5%. Setiap
                  pembayaran baru otomatis memotong 15% hingga utang lunas.
                </p>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.06] pt-4 font-mono text-[11px] text-[#71717A]">
                <span>Ambang Layak: Skor &gt;= 400</span>
                <span className="text-[#FAFAFA]">Plafon: Hingga 30% Volume Terverifikasi</span>
              </div>
            </div>
          </article>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 5. ARCHITECTURE SCHEMATIC & VERIFIED BASE SEPOLIA CONTRACTS         */}
      {/* =================================================================== */}
      <section className="mx-auto max-w-6xl space-y-12 px-4 pb-20 sm:px-6">
        {/* Schematic Anchor */}
        <div id="arsitektur" className="scroll-mt-20">
          <div className="mb-5">
            <p className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
              On-Chain Execution Topology
            </p>
            <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#FAFAFA]">
              Arsitektur Settlement &amp; Routing Kontrak
            </h2>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#111113] p-5 sm:p-6">
            <svg
              viewBox="0 0 1040 210"
              className="h-auto w-full min-w-[760px]"
              role="img"
              aria-label="Arsitektur Settlement Smart Contract Meris Protocol"
            >
              <defs>
                <path id="arch-1" d="M 210 105 L 348 105" />
                <path id="arch-op" d="M 602 105 C 668 105, 682 40, 748 40" />
                <path id="arch-sv" d="M 602 105 L 748 105" />
                <path id="arch-tx" d="M 602 105 C 668 105, 682 170, 748 170" />
              </defs>

              <rect
                x="16"
                y="67"
                width="194"
                height="76"
                rx="6"
                fill="#09090B"
                stroke="#27272A"
                strokeWidth="1"
              />
              <text x="30" y="90" fill="#71717A" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                01 // QRIS INGRESS
              </text>
              <text x="30" y="111" fill="#FAFAFA" fontSize="13" fontWeight="600">
                MockIDRX Settlement
              </text>
              <text x="30" y="129" fill="#A1A1AA" fontSize="10" fontFamily="JetBrains Mono, monospace">
                18 Decimals · EIP-2612
              </text>

              <use href="#arch-1" stroke="#3F3F46" strokeWidth="1.5" strokeDasharray="4 5" fill="none" />
              <circle r="3" fill="#10B981">
                <animateMotion dur="1.8s" repeatCount="indefinite">
                  <mpath href="#arch-1" />
                </animateMotion>
              </circle>
              <text
                x="279"
                y="95"
                textAnchor="middle"
                fill="#A1A1AA"
                fontSize="9.5"
                fontFamily="JetBrains Mono, monospace"
              >
                TYPE 0x04
              </text>

              <rect
                x="348"
                y="53"
                width="254"
                height="104"
                rx="6"
                fill="#09090B"
                stroke="#10B981"
                strokeOpacity="0.55"
                strokeWidth="1.2"
              />
              <text
                x="364"
                y="76"
                fill="#10B981"
                fontSize="9.5"
                fontFamily="JetBrains Mono, monospace"
              >
                02 // DELEGATED EOA (0xef0100...)
              </text>
              <text x="364" y="99" fill="#FAFAFA" fontSize="14" fontWeight="700">
                MerchantAccount7702
              </text>
              <text
                x="364"
                y="118"
                fill="#A1A1AA"
                fontSize="10"
                fontFamily="JetBrains Mono, monospace"
              >
                15% Credit Auto-Repay Hook
              </text>
              <text
                x="364"
                y="136"
                fill="#71717A"
                fontSize="9.5"
                fontFamily="JetBrains Mono, monospace"
              >
                ERC-7201 Slot: 0xed08...9700
              </text>

              <use href="#arch-op" stroke="#52525B" strokeWidth="1.4" fill="none" />
              <use href="#arch-sv" stroke="#10B981" strokeWidth="2" fill="none" />
              <use href="#arch-tx" stroke="#F59E0B" strokeOpacity="0.7" strokeWidth="1.4" fill="none" />

              <circle r="2.6" fill="#FAFAFA">
                <animateMotion dur="2.2s" repeatCount="indefinite">
                  <mpath href="#arch-op" />
                </animateMotion>
              </circle>
              <circle r="3.2" fill="#10B981">
                <animateMotion dur="1.5s" repeatCount="indefinite">
                  <mpath href="#arch-sv" />
                </animateMotion>
              </circle>
              <circle r="2.6" fill="#F59E0B">
                <animateMotion dur="2.9s" repeatCount="indefinite">
                  <mpath href="#arch-tx" />
                </animateMotion>
              </circle>

              <rect
                x="748"
                y="16"
                width="276"
                height="48"
                rx="5"
                fill="#09090B"
                stroke="#27272A"
                strokeWidth="1"
              />
              <text
                x="764"
                y="37"
                fill="#FAFAFA"
                fontSize="11.5"
                fontWeight="600"
                fontFamily="JetBrains Mono, monospace"
              >
                20.0% · Liquid OpEx (EOA)
              </text>
              <text
                x="764"
                y="53"
                fill="#71717A"
                fontSize="9.5"
                fontFamily="JetBrains Mono, monospace"
              >
                OpEx Cap Excess -&gt; Auto-Sweep
              </text>

              <rect
                x="748"
                y="81"
                width="276"
                height="48"
                rx="5"
                fill="#09090B"
                stroke="#10B981"
                strokeOpacity="0.45"
                strokeWidth="1"
              />
              <text
                x="764"
                y="102"
                fill="#10B981"
                fontSize="11.5"
                fontWeight="600"
                fontFamily="JetBrains Mono, monospace"
              >
                79.5% · IDRXSavingsVault (sIDRX)
              </text>
              <text
                x="764"
                y="118"
                fill="#A1A1AA"
                fontSize="9.5"
                fontFamily="JetBrains Mono, monospace"
              >
                ERC-4626 Yield + Swept Capital
              </text>

              <rect
                x="748"
                y="146"
                width="276"
                height="48"
                rx="5"
                fill="#09090B"
                stroke="#F59E0B"
                strokeOpacity="0.45"
                strokeWidth="1"
              />
              <text
                x="764"
                y="167"
                fill="#F59E0B"
                fontSize="11.5"
                fontWeight="600"
                fontFamily="JetBrains Mono, monospace"
              >
                0.5% · TaxEscrowVault
              </text>
              <text
                x="764"
                y="183"
                fill="#71717A"
                fontSize="9.5"
                fontFamily="JetBrains Mono, monospace"
              >
                Rolling 30-Day PPh Final SPT Lock
              </text>
            </svg>
          </div>
        </div>

        {/* Verified Contracts Table Anchor */}
        <div id="kontrak" className="scroll-mt-20">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                Verified Deployment · Chain ID 84532
              </p>
              <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#FAFAFA]">
                Registri Kontrak Base Sepolia
              </h2>
            </div>
            <span className="font-mono text-[11px] text-[#71717A]">
              EIP-55 Checksummed · BaseScan Verified
            </span>
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111113]">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] bg-[#09090B]/60 font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                    <th className="px-5 py-3.5 font-medium">Kontrak</th>
                    <th className="px-5 py-3.5 font-medium">Standar Teknis</th>
                    <th className="px-5 py-3.5 font-medium">Fungsi Protokol</th>
                    <th className="px-5 py-3.5 text-right font-medium">Alamat Base Sepolia</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {contractRegistry.map((item) => (
                    <tr key={item.id} className="transition-colors hover:bg-white/[0.02]">
                      <td className="px-5 py-3.5 font-mono font-semibold text-[#FAFAFA]">
                        {item.name}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-[11px] text-[#10B981]">
                        {item.standard}
                      </td>
                      <td className="px-5 py-3.5 text-[#A1A1AA]">{item.role}</td>
                      <td className="px-5 py-3.5 text-right">
                        {item.address && item.explorerUrl ? (
                          <div className="inline-flex items-center justify-end gap-1.5 font-mono">
                            <button
                              type="button"
                              onClick={() => handleCopyText(item.id, item.address!)}
                              title="Salin alamat kontrak"
                              className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#09090B] px-2.5 py-1 text-[11px] tabular-nums text-[#E4E4E7] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
                            >
                              <span>{shortenAddress(item.address, 6)}</span>
                              {copiedId === item.id ? (
                                <Check className="h-3 w-3 text-[#10B981]" />
                              ) : (
                                <Copy className="h-3 w-3 text-[#71717A]" />
                              )}
                            </button>
                            <a
                              href={item.explorerUrl}
                              target="_blank"
                              rel="noreferrer"
                              title="Buka di BaseScan Sepolia"
                              className="inline-flex items-center rounded border border-white/[0.08] bg-[#09090B] p-1.5 text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        ) : (
                          <span className="font-mono text-[11px] text-[#71717A]">Belum Dikonfigurasi</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 6. MINIMALIST INSTITUTIONAL FOOTER                                  */}
      {/* =================================================================== */}
      <footer className="border-t border-white/[0.08] bg-[#09090B]">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-4 py-10 sm:flex-row sm:items-center sm:px-6">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-6 w-6 items-center justify-center rounded bg-[#FAFAFA] font-mono text-[11px] font-bold text-[#09090B]">
                K
              </div>
              <span className="font-mono text-xs font-semibold tracking-wider text-[#FAFAFA]">
                MERIS PROTOCOL // KORA-PAYFI
              </span>
            </div>
            <p className="mt-2 font-mono text-[11px] text-[#71717A]">
              EIP-7702 · ERC-7201 · ERC-4626 · EIP-2612 · EIP-1153 · Base Sepolia (84532)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <a
              href="https://github.com/nalatif7114/meris-protocol"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111113] px-3.5 py-2 font-mono text-xs text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
            >
              <span>nalatif7114/meris-protocol</span>
              <ExternalLink className="h-3 w-3" />
            </a>

            <button
              type="button"
              onClick={() => onOpenTerminal('cashier')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FAFAFA] px-4 py-2 text-xs font-semibold text-[#09090B] transition-colors hover:bg-zinc-200"
            >
              <span>Launch Terminal</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
