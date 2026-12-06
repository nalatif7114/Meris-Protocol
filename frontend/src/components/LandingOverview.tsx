import { useMemo, useState } from 'react';
import { useBytecode, useReadContract, useReadContracts } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { formatUnits, type Address } from 'viem';
import { ArrowRight, Check, Copy, ExternalLink } from 'lucide-react';
import {
  IDRX_SAVINGS_VAULT_ABI,
  MERCHANT_ACCOUNT_7702_ABI,
} from '../config/abis';
import { getResolvedContracts, getVerifiedContractRegistry } from '../config/contracts';
import { ENV, isConfiguredAddress } from '../config/wagmi';
import { formatIDR, formatWeiToIDR, shortenAddress } from '../utils/format';

interface LandingOverviewProps {
  merchantAddress: Address;
  relayerOnline: boolean;
  relayerCreditLineAddress: Address | null;
  onOpenTerminal: (targetTab?: 'cashier' | 'vault' | 'credit', presetAmountIDR?: number) => void;
}

const SLIDER_PRESETS = [250_000, 1_500_000, 5_000_000, 10_000_000];

const PROTOCOL_PILLARS = [
  {
    index: '01 // ACCOUNT ABSTRACTION',
    title: 'EIP-7702 EOA Delegation',
    spec: '0xef0100... · ERC-7201 · EIP-1153',
    description:
      'Merchant tetap menggunakan alamat EOA standar tanpa migrasi ke dompet kontrak baru. Seluruh variabel akuntansi diisolasi ketat pada slot ERC-7201 dengan penjaga reentrancy TSTORE/TLOAD.',
  },
  {
    index: '02 // DETERMINISTIC ROUTING',
    title: 'Atomic 3-Way Treasury Split',
    spec: '2000 / 7950 / 50 BPS · 0 WEI LEAK',
    description:
      'Setiap settlement QRIS yang mendarat langsung terbelah dalam satu transaksi atomik ke saldo operasional cair, brankas berbunga ERC-4626, dan cadangan pajak—tanpa sisa allowance menggantung.',
  },
  {
    index: '03 // IDLE LIQUIDITY AUTOMATION',
    title: 'Programmable OpEx Cap & Auto-Sweep',
    spec: 'EIP-712 SIGNED RULE · sIDRX VAULT',
    description:
      'Tetapkan plafon kas operasional harian. Saat saldo cair EOA telah terisi penuh, kelebihan alokasi 20% dari transaksi berikutnya otomatis disapu masuk ke brankas berbunga sIDRX.',
  },
  {
    index: '04 // UNDERCOLLATERALIZED CREDIT',
    title: 'Cash-Flow Credit & 15% Auto-Repay',
    spec: '0-1000 SCORE · 1500 BPS DEDUCTION',
    description:
      'Skor kredit dihitung langsung dari volume QRIS terverifikasi dan kepatuhan pajak PPh 0,5% on-chain. Pinjaman modal kerja dilunasi otomatis lewat potongan 15% setiap ada penjualan baru.',
  },
] as const;

/**
 * Menghitung akumulasi pokok + bunga harian majemuk untuk setoran rutin harian `dailyDeposit`
 * selama `days` hari dengan tingkat bunga tahunan `apyPercent`.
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

export function LandingOverview({
  merchantAddress,
  relayerOnline,
  relayerCreditLineAddress,
  onOpenTerminal,
}: LandingOverviewProps) {
  const [dailyOmzetIDR, setDailyOmzetIDR] = useState<number>(1_500_000);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const resolvedContracts = useMemo(
    () => getResolvedContracts(relayerCreditLineAddress),
    [relayerCreditLineAddress]
  );

  const contractRegistry = useMemo(
    () => getVerifiedContractRegistry(relayerCreditLineAddress),
    [relayerCreditLineAddress]
  );

  const merchantConfigured = isConfiguredAddress(merchantAddress);

  // Live Base Sepolia Telemetry via existing Wagmi setup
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
  const vaultYieldWei = (vaultReads?.[1]?.result as bigint | undefined) ?? 0n;
  const merchantVolumeWei = creditProfile?.totalVolumeIDR ?? (accountingStats ? accountingStats[0] : 0n);
  const managedVolumeWei = merchantVolumeWei > vaultTvlWei ? merchantVolumeWei : vaultTvlWei;

  // Fallback heuristic score if Stage 4 contract on-chain hasn't exposed getCreditProfile yet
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

  // Interactive Projections (30 Days & 365 Days)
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

  function scrollToContracts() {
    const el = document.getElementById('verified-contracts');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  return (
    <div className="space-y-16 pb-8 pt-4 sm:space-y-20 sm:pt-8">
      {/* =================================================================== */}
      {/* 1. HERO SECTION (ASYMMETRIC 2-COLUMN SPLIT)                         */}
      {/* =================================================================== */}
      <section className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10">
        {/* Left Column: Editorial Value Proposition */}
        <div className="lg:col-span-7">
          <div className="inline-flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#111113] px-3 py-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
            <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[#A1A1AA]">
              BASE SEPOLIA • EIP-7702 TYPE 0X04 • ZERO-ETH ONBOARDING
            </span>
          </div>

          <h1 className="mt-5 text-3xl font-bold leading-[1.12] tracking-tight text-[#FAFAFA] sm:text-5xl">
            Ubah EOA Kasir UMKM Menjadi Smart Treasury Otomatis.
          </h1>

          <p className="mt-5 max-w-2xl text-sm leading-relaxed text-[#A1A1AA] sm:text-base">
            Infrastruktur PayFi non-kustodial yang membelah setiap settlement pembayaran QRIS secara
            atomik dalam satu transaksi tanpa biaya gas bagi merchant:{' '}
            <span className="font-medium text-[#FAFAFA]">20% Operasional Cair</span>,{' '}
            <span className="font-medium text-[#10B981]">
              79,5% Tabungan Berbunga ERC-4626 (`sIDRX`)
            </span>
            , dan{' '}
            <span className="font-medium text-[#F59E0B]">0,5% Escrow Pajak PPh Final 30 Hari</span>
            —dilengkapi lini modal kerja berbasis arus kas on-chain.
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

            <button
              type="button"
              onClick={scrollToContracts}
              className="inline-flex items-center gap-2 rounded-lg border border-white/[0.12] bg-[#111113] px-5 py-3 text-sm font-medium text-[#FAFAFA] transition-colors hover:border-white/25 hover:bg-[#18181B]"
            >
              <span>Lihat Arsitektur &amp; Kontrak</span>
            </button>
          </div>

          {/* Technical Invariants Strip */}
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-white/[0.06] pt-5 font-mono text-[11px] text-[#71717A]">
            <span>ERC-7201 Namespaced Storage</span>
            <span>EIP-1153 Transient Guard</span>
            <span>EIP-2612 Gasless Spend</span>
          </div>
        </div>

        {/* Right Column: Live Protocol Telemetry Card */}
        <div className="lg:col-span-5">
          <div className="rounded-xl border border-white/[0.1] bg-[#111113] p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-white/[0.06] pb-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
                  Live Protocol Telemetry
                </p>
                <h2 className="mt-0.5 font-mono text-xs font-semibold text-[#FAFAFA]">
                  BASE SEPOLIA RPC · CHAIN 84532
                </h2>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#09090B] px-2.5 py-1 font-mono text-[10px] text-[#A1A1AA]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    relayerOnline ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
                  }`}
                />
                {relayerOnline ? 'RELAYER ONLINE' : 'READ-ONLY RPC'}
              </span>
            </div>

            <div className="mt-4 space-y-3">
              {/* Metric 1: Total Volume QRIS Terkelola */}
              <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                    Total Volume QRIS Terkelola
                  </span>
                  <span className="font-mono text-[10px] text-[#10B981]">ON-CHAIN</span>
                </div>
                <p className="mt-1.5 font-mono text-2xl font-semibold tracking-tight tabular-nums text-[#FAFAFA]">
                  {formatWeiToIDR(managedVolumeWei)}
                </p>
                <p className="mt-1 font-mono text-[11px] tabular-nums text-[#71717A]">
                  TVL Vault sIDRX: {formatWeiToIDR(vaultTvlWei)}
                </p>
              </div>

              {/* Metric 2 & 3: EOA Delegation & Vault APY */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                    Status Delegasi EOA
                  </span>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        isDelegated7702 ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
                      }`}
                    />
                    <span className="font-mono text-xs font-semibold text-[#FAFAFA]">
                      {isDelegated7702 ? '0xef0100... Aktif' : 'Siap Delegasi'}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[10px] text-[#71717A]">
                    {merchantConfigured ? shortenAddress(merchantAddress, 5) : 'EOA Demo'}
                  </p>
                </div>

                <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                    APY Vault `sIDRX`
                  </span>
                  <p className="mt-1.5 font-mono text-base font-bold tabular-nums text-[#10B981]">
                    {ENV.estimatedApyPercent.toFixed(2).replace('.', ',')}% p.a.
                  </p>
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums text-[#71717A]">
                    Yield Dist: +{formatWeiToIDR(vaultYieldWei, false)}
                  </p>
                </div>
              </div>

              {/* Metric 4: Active Merchant Credit Score */}
              <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5">
                <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                  <span className="text-[10px] uppercase tracking-wider text-[#71717A]">
                    Skor Kredit Merchant Aktif
                  </span>
                  <span className="font-semibold text-[#FAFAFA]">
                    {liveCreditScore} <span className="text-[#71717A]">/ 1000</span>
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#18181B]">
                  <div
                    style={{ width: `${Math.min(100, liveCreditScore / 10)}%` }}
                    className={`h-full transition-all duration-500 ${
                      liveCreditScore >= 400 ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
                    }`}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 2. INTERACTIVE REVENUE SPLIT & YIELD SIMULATOR                      */}
      {/* =================================================================== */}
      <section className="rounded-xl border border-white/[0.08] bg-[#111113] p-6 sm:p-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.06] pb-5">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
              Interactive Treasury Projection
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#FAFAFA]">
              Simulator Alokasi Omzet QRIS &amp; Imbal Hasil UMKM
            </h2>
          </div>
          <span className="font-mono text-xs text-[#A1A1AA]">
            Rasio Protokol: <span className="text-[#FAFAFA]">20%</span> /{' '}
            <span className="text-[#10B981]">79,5%</span> /{' '}
            <span className="text-[#F59E0B]">0,5%</span>
          </span>
        </div>

        {/* Slider Controls */}
        <div className="mt-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label
              htmlFor="daily-omzet-slider"
              className="font-mono text-xs uppercase tracking-wider text-[#A1A1AA]"
            >
              Rata-Rata Omzet QRIS Harian
            </label>
            <span className="font-mono text-2xl font-bold tracking-tight tabular-nums text-[#FAFAFA] sm:text-3xl">
              {formatIDR(dailyOmzetIDR, false)}
              <span className="ml-1.5 text-xs font-normal text-[#71717A]">/ hari</span>
            </span>
          </div>

          <input
            id="daily-omzet-slider"
            type="range"
            min={100_000}
            max={10_000_000}
            step={50_000}
            value={dailyOmzetIDR}
            onChange={(e) => setDailyOmzetIDR(Number(e.target.value))}
            className="mt-4 h-2 w-full cursor-pointer appearance-none rounded-lg bg-[#27272A] accent-[#10B981]"
          />

          <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums text-[#71717A]">
            <span>Rp 100.000</span>
            <div className="flex flex-wrap gap-1.5">
              {SLIDER_PRESETS.map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setDailyOmzetIDR(val)}
                  className={`rounded border px-2 py-0.5 text-[10px] transition-colors ${
                    dailyOmzetIDR === val
                      ? 'border-[#FAFAFA] bg-[#FAFAFA] font-semibold text-[#09090B]'
                      : 'border-white/[0.08] bg-[#09090B] text-[#A1A1AA] hover:border-white/25 hover:text-[#FAFAFA]'
                  }`}
                >
                  {formatIDR(val, false)}
                </button>
              ))}
            </div>
            <span>Rp 10.000.000</span>
          </div>
        </div>

        {/* Side-by-Side 30-Day & 1-Year Projection Matrix */}
        <div className="mt-7 grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Horizon A: 30 Hari (1 Siklus SPT) */}
          <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-5">
            <div className="flex items-center justify-between border-b border-white/[0.06] pb-3">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#FAFAFA]">
                Proyeksi 30 Hari (1 Masa Pajak)
              </span>
              <span className="font-mono text-xs tabular-nums text-[#71717A]">
                Bruto {formatIDR(projections.month.gross, false)}
              </span>
            </div>

            <div className="mt-3 divide-y divide-white/[0.06] text-xs">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#A1A1AA]">Dana Operasional Cair (20,0%)</span>
                <span className="font-mono font-semibold tabular-nums text-[#FAFAFA]">
                  {formatIDR(projections.month.opex, false)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <div>
                  <span className="text-[#A1A1AA]">Akumulasi Tabungan `sIDRX` (79,5%)</span>
                  <span className="ml-2 font-mono text-[10px] text-[#10B981]">
                    +{formatIDR(Math.round(projections.month.savingsYield), false)} yield
                  </span>
                </div>
                <span className="font-mono font-semibold tabular-nums text-[#10B981]">
                  {formatIDR(Math.round(projections.month.savingsTotal), false)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#A1A1AA]">Cadangan PPh Final PP 55/2022 (0,5%)</span>
                <span className="font-mono font-semibold tabular-nums text-[#F59E0B]">
                  {formatIDR(projections.month.tax, false)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 last:pb-0">
                <span className="text-[#A1A1AA]">Estimasi Plafon Modal Kerja (30%)</span>
                <span className="font-mono font-semibold tabular-nums text-[#E4E4E7]">
                  {formatIDR(projections.month.creditLimit, false)}
                </span>
              </div>
            </div>
          </div>

          {/* Horizon B: 1 Tahun (365 Hari) */}
          <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-5">
            <div className="flex items-center justify-between border-b border-white/[0.06] pb-3">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#FAFAFA]">
                Proyeksi 1 Tahun (365 Hari)
              </span>
              <span className="font-mono text-xs tabular-nums text-[#71717A]">
                Bruto {formatIDR(projections.year.gross, false)}
              </span>
            </div>

            <div className="mt-3 divide-y divide-white/[0.06] text-xs">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#A1A1AA]">Dana Operasional Cair (20,0%)</span>
                <span className="font-mono font-semibold tabular-nums text-[#FAFAFA]">
                  {formatIDR(projections.year.opex, false)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <div>
                  <span className="text-[#A1A1AA]">Akumulasi Tabungan `sIDRX` (79,5%)</span>
                  <span className="ml-2 font-mono text-[10px] text-[#10B981]">
                    +{formatIDR(Math.round(projections.year.savingsYield), false)} yield
                  </span>
                </div>
                <span className="font-mono font-semibold tabular-nums text-[#10B981]">
                  {formatIDR(Math.round(projections.year.savingsTotal), false)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#A1A1AA]">Total Pajak PPh Terproteksi (0,5%)</span>
                <span className="font-mono font-semibold tabular-nums text-[#F59E0B]">
                  {formatIDR(projections.year.tax, false)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 last:pb-0">
                <span className="text-[#A1A1AA]">Kapasitas Kredit Terbuka (30%)</span>
                <span className="font-mono font-semibold tabular-nums text-[#E4E4E7]">
                  {formatIDR(projections.year.creditLimit, false)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Handoff CTA to QRIS Cashier */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.06] pt-5">
          <p className="text-xs text-[#71717A]">
            Uji langsung pembagian nominal{' '}
            <span className="font-mono text-[#FAFAFA]">{formatIDR(dailyOmzetIDR, false)}</span> di
            terminal kasir Base Sepolia dengan biaya gas Rp 0.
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
      {/* 3. CORE PROTOCOL PILLARS (BENTO GRID 4 CARDS)                       */}
      {/* =================================================================== */}
      <section>
        <div className="mb-6">
          <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
            Core Engineering Architecture
          </p>
          <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#FAFAFA]">
            Empat Pilar Protokol Meris (Kora-PayFi)
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {PROTOCOL_PILLARS.map((pillar) => (
            <article
              key={pillar.index}
              className="terminal-surface-hover flex flex-col justify-between rounded-xl p-6"
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                    {pillar.index}
                  </span>
                  <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-0.5 font-mono text-[10px] text-[#71717A]">
                    {pillar.spec}
                  </span>
                </div>
                <h3 className="mt-3 text-base font-semibold tracking-tight text-[#FAFAFA]">
                  {pillar.title}
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-[#A1A1AA]">{pillar.description}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* =================================================================== */}
      {/* 4. ON-CHAIN ARCHITECTURE & VERIFIED CONTRACTS TABLE                 */}
      {/* =================================================================== */}
      <section id="verified-contracts" className="scroll-mt-20 space-y-6">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
            Verified On-Chain Topology · Chain ID 84532
          </p>
          <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#FAFAFA]">
            Alur Eksekusi Atomik &amp; Registri Smart Contract Base Sepolia
          </h2>
        </div>

        {/* Precision Inline SVG Execution Diagram */}
        <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#111113] p-5">
          <svg
            viewBox="0 0 1040 210"
            className="min-w-[760px] w-full h-auto"
            role="img"
            aria-label="Alur Eksekusi Smart Contract Meris Protocol"
          >
            <defs>
              <path id="lp-1" d="M 210 105 L 348 105" />
              <path id="lp-op" d="M 602 105 C 668 105, 682 40, 748 40" />
              <path id="lp-sv" d="M 602 105 L 748 105" />
              <path id="lp-tx" d="M 602 105 C 668 105, 682 170, 748 170" />
            </defs>

            {/* Ingress Node */}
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

            {/* Conduit 1 */}
            <use href="#lp-1" stroke="#3F3F46" strokeWidth="1.5" strokeDasharray="4 5" fill="none" />
            <circle r="3" fill="#10B981">
              <animateMotion dur="1.8s" repeatCount="indefinite">
                <mpath href="#lp-1" />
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

            {/* Center Node: MerchantAccount7702 */}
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

            {/* Split Conduits */}
            <use href="#lp-op" stroke="#52525B" strokeWidth="1.4" fill="none" />
            <use href="#lp-sv" stroke="#10B981" strokeWidth="2" fill="none" />
            <use href="#lp-tx" stroke="#F59E0B" strokeOpacity="0.7" strokeWidth="1.4" fill="none" />

            <circle r="2.6" fill="#FAFAFA">
              <animateMotion dur="2.2s" repeatCount="indefinite">
                <mpath href="#lp-op" />
              </animateMotion>
            </circle>
            <circle r="3.2" fill="#10B981">
              <animateMotion dur="1.5s" repeatCount="indefinite">
                <mpath href="#lp-sv" />
              </animateMotion>
            </circle>
            <circle r="2.6" fill="#F59E0B">
              <animateMotion dur="2.9s" repeatCount="indefinite">
                <mpath href="#lp-tx" />
              </animateMotion>
            </circle>

            {/* Target 1: OpEx */}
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

            {/* Target 2: Savings */}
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

            {/* Target 3: Tax */}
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

        {/* Verified Base Sepolia Contracts Registry Table */}
        <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113]">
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
      </section>

      {/* =================================================================== */}
      {/* 5. MINIMALIST INSTITUTIONAL FOOTER                                  */}
      {/* =================================================================== */}
      <footer className="border-t border-white/[0.08] pt-8">
        <div className="flex flex-col items-start justify-between gap-6 sm:flex-row sm:items-center">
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
              <span>Buka Terminal POS &amp; Treasury</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
