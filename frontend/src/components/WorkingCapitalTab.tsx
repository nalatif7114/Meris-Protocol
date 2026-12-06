import { useEffect, useMemo, useState } from 'react';
import { useBytecode, useReadContract } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { formatUnits, type Address } from 'viem';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  MERCHANT_ACCOUNT_7702_ABI,
  MERCHANT_CREDIT_LINE_ABI,
  MOCK_IDRX_ABI,
} from '../config/abis';
import { ENV, isConfiguredAddress } from '../config/wagmi';
import type { ConfigureSweepResponse, DrawCreditResponse } from '../types/kora';
import { formatIDR, formatWeiToIDR, shortenAddress } from '../utils/format';

interface WorkingCapitalTabProps {
  merchantAddress: Address;
  relayerCreditLineAddress: Address | null;
  refreshTrigger: number;
  onActionSuccess: () => void;
}

interface ActionBanner {
  type: 'success' | 'error';
  title: string;
  detail: string;
  txUrl?: string;
}

const CAP_PRESETS = [50_000, 100_000, 250_000, 500_000];

export function WorkingCapitalTab({
  merchantAddress,
  relayerCreditLineAddress,
  refreshTrigger,
  onActionSuccess,
}: WorkingCapitalTabProps) {
  const [banner, setBanner] = useState<ActionBanner | null>(null);

  // Panel 1: Programmable Sweep Rules form state
  const [capInput, setCapInput] = useState<string>('100000');
  const [sweepEnabled, setSweepEnabled] = useState<boolean>(true);
  const [hasInitializedForm, setHasInitializedForm] = useState<boolean>(false);
  const [isSavingSweep, setIsSavingSweep] = useState<boolean>(false);

  // Panel 2: Working Capital Draw form state
  const [drawInput, setDrawInput] = useState<string>('');
  const [isDrawingCredit, setIsDrawingCredit] = useState<boolean>(false);

  const contractsReady =
    isConfiguredAddress(ENV.contracts.mockIdrx) &&
    isConfiguredAddress(ENV.contracts.merchantAccount7702) &&
    isConfiguredAddress(merchantAddress);

  // Check if Merchant EOA is delegated to current MerchantAccount7702
  const { data: merchantCode, refetch: refetchCode } = useBytecode({
    address: merchantAddress,
    chainId: baseSepolia.id,
    query: { enabled: contractsReady },
  });

  const expectedDelegationCode = `0xef0100${ENV.contracts.merchantAccount7702.slice(2).toLowerCase()}`;
  const isDelegated = Boolean(
    merchantCode && merchantCode.toLowerCase().startsWith(expectedDelegationCode)
  );

  // Auto-resolve MerchantCreditLine address: Env -> Relayer Health -> on-chain activeCreditLine()
  const { data: onChainCreditLine } = useReadContract({
    address: ENV.contracts.merchantAccount7702,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'activeCreditLine',
    chainId: baseSepolia.id,
    query: { enabled: contractsReady },
  });

  const resolvedCreditLineAddress: Address | null = isConfiguredAddress(ENV.contracts.merchantCreditLine)
    ? ENV.contracts.merchantCreditLine
    : isConfiguredAddress(relayerCreditLineAddress)
      ? relayerCreditLineAddress
      : isConfiguredAddress(onChainCreditLine)
        ? onChainCreditLine
        : null;

  // Read liquid OpEx balance
  const { data: operationalWei = 0n, refetch: refetchOpEx } = useReadContract({
    address: ENV.contracts.mockIdrx,
    abi: MOCK_IDRX_ABI,
    functionName: 'balanceOf',
    args: [merchantAddress],
    chainId: baseSepolia.id,
    query: { enabled: contractsReady, refetchInterval: 8_000 },
  });

  // Read on-chain Sweep Config from EOA (when delegated)
  const { data: sweepConfig, refetch: refetchSweepConfig } = useReadContract({
    address: merchantAddress,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'getSweepConfig',
    chainId: baseSepolia.id,
    query: { enabled: contractsReady && isDelegated, refetchInterval: 8_000 },
  });

  // Read on-chain Credit Profile via Singleton Implementation (safe even if EOA not yet delegated!)
  const {
    data: creditProfile,
    isFetching: isFetchingProfile,
    refetch: refetchCreditProfile,
  } = useReadContract({
    address: ENV.contracts.merchantAccount7702,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'getCreditProfile',
    args: [merchantAddress],
    chainId: baseSepolia.id,
    query: { enabled: contractsReady, refetchInterval: 8_000 },
  });

  // Read Loan Summary from MerchantCreditLine
  const { data: loanSummary, refetch: refetchLoanSummary } = useReadContract({
    address: resolvedCreditLineAddress ?? ENV.contracts.merchantAccount7702,
    abi: MERCHANT_CREDIT_LINE_ABI,
    functionName: 'getMerchantLoanSummary',
    args: [merchantAddress],
    chainId: baseSepolia.id,
    query: {
      enabled: contractsReady && Boolean(resolvedCreditLineAddress),
      refetchInterval: 8_000,
    },
  });

  // Sync initial form state from on-chain sweepConfig once loaded
  useEffect(() => {
    if (sweepConfig && !hasInitializedForm) {
      const currentCapNum = Math.floor(Number(formatUnits(sweepConfig[0], 18)));
      if (currentCapNum > 0 || sweepConfig[1]) {
        setCapInput(String(currentCapNum));
        setSweepEnabled(sweepConfig[1]);
      }
      setHasInitializedForm(true);
    }
  }, [sweepConfig, hasInitializedForm]);

  // Reset form initialization flag when merchantAddress changes
  useEffect(() => {
    setHasInitializedForm(false);
  }, [merchantAddress]);

  function refreshAll() {
    void refetchCode();
    void refetchOpEx();
    void refetchSweepConfig();
    void refetchCreditProfile();
    void refetchLoanSummary();
  }

  useEffect(() => {
    if (refreshTrigger > 0) {
      refreshAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTrigger]);

  // Derived Telemetry
  const onChainOpexCapWei = sweepConfig ? sweepConfig[0] : 0n;
  const onChainSweepEnabled = sweepConfig ? sweepConfig[1] : false;
  const totalSweptWei = sweepConfig ? sweepConfig[2] : 0n;
  const totalRepaidTelemetryWei = sweepConfig ? sweepConfig[3] : 0n;

  const totalVolumeWei = creditProfile?.totalVolumeIDR ?? 0n;
  const settlementCount = Number(creditProfile?.settlementCount ?? 0n);
  const totalTaxPaidWei = creditProfile?.totalTaxPaidIDR ?? 0n;
  const taxCompliancePct = Number(creditProfile?.taxComplianceBps ?? 0n) / 100;
  const creditScore = Number(creditProfile?.creditScore ?? 0);
  const maxCreditLimitWei = creditProfile?.maxCreditLimitIDR ?? 0n;
  const isEligible = Boolean(creditProfile?.eligible);

  const activeDebtWei = loanSummary ? loanSummary[0] : 0n;
  const availableBorrowWei =
    loanSummary
      ? loanSummary[2]
      : maxCreditLimitWei > activeDebtWei
        ? maxCreditLimitWei - activeDebtWei
        : 0n;
  const cycleOriginDebtWei = loanSummary ? loanSummary[5] : 0n;
  const cycleRepaidWei = loanSummary ? loanSummary[6] : 0n;
  const poolLiquidityWei = loanSummary ? loanSummary[7] : 0n;

  const availableBorrowNum = Number(formatUnits(availableBorrowWei, 18));
  const operationalNum = Number(formatUnits(operationalWei, 18));
  const configuredCapNum = Number(formatUnits(onChainOpexCapWei, 18));

  const capUtilizationPct = useMemo(() => {
    const targetCap = onChainSweepEnabled && configuredCapNum > 0
      ? configuredCapNum
      : Number(capInput.replace(/[^0-9]/g, '')) || 0;
    if (targetCap <= 0) return 0;
    return Math.min(100, (operationalNum / targetCap) * 100);
  }, [onChainSweepEnabled, configuredCapNum, capInput, operationalNum]);

  const repaymentProgressPct = useMemo(() => {
    if (cycleOriginDebtWei <= 0n) return activeDebtWei === 0n ? 0 : 0;
    const originNum = Number(formatUnits(cycleOriginDebtWei, 18));
    const repaidNum = Number(formatUnits(cycleRepaidWei, 18));
    if (originNum <= 0) return 0;
    return Math.min(100, (repaidNum / originNum) * 100);
  }, [cycleOriginDebtWei, cycleRepaidWei, activeDebtWei]);

  // Validation for Credit Draw Input
  const drawValidation = useMemo(() => {
    const cleaned = drawInput.replace(/[^0-9.]/g, '');
    const num = Number(cleaned);
    if (!cleaned) return { num: 0, error: null, isValid: false };
    if (!Number.isFinite(num) || num <= 0) {
      return { num: 0, error: 'Nominal harus lebih besar dari Rp 0.', isValid: false };
    }
    if (!isEligible) {
      return {
        num,
        error: 'Skor kredit belum mencapai ambang kelayakan minimum (400/1000).',
        isValid: false,
      };
    }
    if (num > availableBorrowNum) {
      return {
        num,
        error: `Melebihi sisa plafon tersedia (${formatWeiToIDR(availableBorrowWei)}).`,
        isValid: false,
      };
    }
    return { num, error: null, isValid: true };
  }, [drawInput, isEligible, availableBorrowNum, availableBorrowWei]);

  // HANDLER 1: Configure Dynamic OpEx Cap & Auto-Sweep
  async function handleSaveSweepConfig() {
    const numericCap = Number(capInput.replace(/[^0-9]/g, '')) || 0;
    setIsSavingSweep(true);
    setBanner(null);

    try {
      const res = await fetch(`${ENV.relayerApiUrl}/api/merchant/configure-sweep`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantAddress,
          opexCapIDR: numericCap,
          autoSweepEnabled: sweepEnabled,
        }),
      });

      const payload = (await res.json()) as ConfigureSweepResponse;
      if (!res.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal menyimpan konfigurasi Auto-Sweep.');
      }

      setBanner({
        type: 'success',
        title: `Aturan Auto-Sweep Diperbarui (${payload.data.autoSweepEnabled ? 'AKTIF' : 'NONAKTIF'})`,
        detail: `Batas saldo operasional cair diset pada ${formatIDR(payload.data.opexCapIDR, false)} secara gasless via EIP-712.`,
        txUrl: payload.data.explorerUrl,
      });

      refreshAll();
      onActionSuccess();
    } catch (err) {
      setBanner({
        type: 'error',
        title: 'Gagal Menyimpan Aturan Auto-Sweep',
        detail: err instanceof Error ? err.message : 'Koneksi ke Backend Relayer gagal.',
      });
    } finally {
      setIsSavingSweep(false);
    }
  }

  // HANDLER 2: Draw Undercollateralized Working Capital
  async function handleDrawCredit() {
    if (!drawValidation.isValid) return;

    setIsDrawingCredit(true);
    setBanner(null);

    try {
      const res = await fetch(`${ENV.relayerApiUrl}/api/credit/draw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantAddress,
          amountIDR: drawValidation.num,
        }),
      });

      const payload = (await res.json()) as DrawCreditResponse;
      if (!res.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal mencairkan modal kerja.');
      }

      setBanner({
        type: 'success',
        title: `Modal Kerja ${formatIDR(payload.data.principalDrawnIDR, false)} Cair ke EOA`,
        detail: `Kewajiban aktif saat ini: ${formatIDR(payload.data.activeDebtAfterIDR)} (termasuk biaya tetap 2,0%). Pelunasan otomatis 15% aktif pada setiap QRIS masuk.`,
        txUrl: payload.data.explorerUrl,
      });

      setDrawInput('');
      refreshAll();
      onActionSuccess();
    } catch (err) {
      setBanner({
        type: 'error',
        title: 'Pencairan Modal Kerja Gagal',
        detail: err instanceof Error ? err.message : 'Koneksi ke Backend Relayer gagal.',
      });
    } finally {
      setIsDrawingCredit(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Notification Banner */}
      {banner && (
        <div
          className={`flex items-start justify-between gap-4 rounded-xl border p-4 text-xs ${
            banner.type === 'success'
              ? 'border-[#10B981]/30 bg-[#10B981]/[0.08] text-[#FAFAFA]'
              : 'border-rose-500/30 bg-rose-500/[0.08] text-rose-100'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {banner.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#10B981]" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            )}
            <div>
              <p className="font-semibold">{banner.title}</p>
              <p className="mt-0.5 text-[#A1A1AA]">{banner.detail}</p>
              {banner.txUrl && (
                <a
                  href={banner.txUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1 font-mono text-[#10B981] hover:underline"
                >
                  BaseScan Sepolia
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="rounded p-1 text-[#71717A] hover:bg-white/[0.06] hover:text-[#FAFAFA]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#111113] px-5 py-4">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
            Stage 05 // Programmable Treasury &amp; Cash-Flow Underwriting
          </p>
          <h1 className="mt-0.5 text-base font-semibold tracking-tight text-[#FAFAFA]">
            Otomasi Sweep Likuiditas &amp; Lini Modal Kerja UMKM
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {resolvedCreditLineAddress && (
            <span className="rounded border border-white/[0.08] bg-[#09090B] px-2.5 py-1 font-mono text-[11px] text-[#A1A1AA]">
              Pool: {shortenAddress(resolvedCreditLineAddress, 4)} · {formatWeiToIDR(poolLiquidityWei, false)}
            </span>
          )}
          <button
            type="button"
            onClick={refreshAll}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#09090B] px-3 py-1.5 font-mono text-[11px] text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
          >
            <RefreshCw className={`h-3 w-3 ${isFetchingProfile ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* Asymmetric 12-Col Bento Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* =============================================================== */}
        {/* PANEL 1 (LEFT 5 COLS): PROGRAMMABLE TREASURY SWEEP RULES        */}
        {/* =============================================================== */}
        <section className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#111113] p-6 lg:col-span-5">
          <div>
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
                  01 · Programmable Treasury Rule
                </p>
                <h2 className="mt-1 text-base font-semibold text-[#FAFAFA]">
                  Dynamic OpEx Cap &amp; Auto-Sweep
                </h2>
              </div>

              {/* Precision Toggle Switch */}
              <button
                type="button"
                role="switch"
                aria-checked={sweepEnabled}
                onClick={() => setSweepEnabled((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  sweepEnabled
                    ? 'border-[#10B981]/50 bg-[#10B981]'
                    : 'border-white/[0.12] bg-[#18181B]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                    sweepEnabled
                      ? 'translate-x-5 bg-[#09090B]'
                      : 'translate-x-1 bg-[#71717A]'
                  }`}
                />
              </button>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-[#A1A1AA]">
              Ketika saldo operasional cair EOA mencapai batas maksimum, kelebihan porsi 20% dari
              settlement QRIS berikutnya otomatis dialihkan ke{' '}
              <span className="font-mono text-[#10B981]">sIDRX Yield Vault</span>.
            </p>

            {/* Input OpEx Cap */}
            <div className="mt-5">
              <div className="mb-1.5 flex items-center justify-between">
                <label className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                  Batas Maksimal OpEx Cair (`opexCapIDR`)
                </label>
                <span
                  className={`font-mono text-[10px] uppercase ${
                    onChainSweepEnabled ? 'text-[#10B981]' : 'text-[#71717A]'
                  }`}
                >
                  On-Chain: {onChainSweepEnabled ? formatWeiToIDR(onChainOpexCapWei, false) : 'OFF'}
                </span>
              </div>

              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-sm text-[#71717A]">
                  Rp
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={
                    capInput.replace(/[^0-9]/g, '')
                      ? Number(capInput.replace(/[^0-9]/g, '')).toLocaleString('id-ID')
                      : ''
                  }
                  onChange={(e) => setCapInput(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="100.000"
                  disabled={isSavingSweep}
                  className="w-full rounded-lg border border-white/[0.1] bg-[#09090B] py-3 pl-11 pr-3.5 font-mono text-lg font-semibold tabular-nums text-[#FAFAFA] outline-none transition-colors focus:border-[#10B981]"
                />
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {CAP_PRESETS.map((preset) => {
                  const active = Number(capInput.replace(/[^0-9]/g, '')) === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCapInput(String(preset))}
                      className={`rounded border px-2.5 py-1 font-mono text-[11px] tabular-nums transition-colors ${
                        active
                          ? 'border-[#FAFAFA] bg-[#FAFAFA] font-semibold text-[#09090B]'
                          : 'border-white/[0.08] bg-[#09090B] text-[#A1A1AA] hover:border-white/25 hover:text-[#FAFAFA]'
                      }`}
                    >
                      {formatIDR(preset, false)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live Cap Utilization & Sweep Telemetry */}
            <div className="mt-5 rounded-lg border border-white/[0.06] bg-[#09090B] p-4">
              <div className="mb-2 flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className="text-[#71717A]">Utilisasi Saldo Cair Saat Ini</span>
                <span className="text-[#FAFAFA]">{capUtilizationPct.toFixed(0)}% dari Cap</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#18181B]">
                <div
                  style={{ width: `${capUtilizationPct}%` }}
                  className={`h-full transition-all duration-500 ${
                    capUtilizationPct >= 100 ? 'bg-[#10B981]' : 'bg-[#E4E4E7]'
                  }`}
                />
              </div>

              <div className="mt-3.5 divide-y divide-white/[0.06] text-xs">
                <div className="flex items-center justify-between py-2">
                  <span className="text-[#71717A]">Saldo Operasional Saat Ini</span>
                  <span className="font-mono tabular-nums text-[#FAFAFA]">
                    {formatWeiToIDR(operationalWei)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 last:pb-0">
                  <span className="text-[#71717A]">Akumulasi Auto-Sweep ke `sIDRX`</span>
                  <span className="font-mono font-medium tabular-nums text-[#10B981]">
                    +{formatWeiToIDR(totalSweptWei)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={isSavingSweep}
            onClick={handleSaveSweepConfig}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg border border-white/[0.14] bg-[#FAFAFA] px-4 py-3 text-xs font-semibold text-[#09090B] transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isSavingSweep ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Menyimpan Aturan via EIP-712 Gasless...</span>
              </>
            ) : (
              <span>Simpan Aturan Auto-Sweep (Rp 0 Gas)</span>
            )}
          </button>
        </section>

        {/* =============================================================== */}
        {/* PANEL 2 (RIGHT 7 COLS): CREDIT SCORE & WORKING CAPITAL LINE     */}
        {/* =============================================================== */}
        <section className="space-y-5 rounded-xl border border-white/[0.08] bg-[#111113] p-6 lg:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
                02 · Cash-Flow Underwriting Engine
              </p>
              <h2 className="mt-1 text-base font-semibold text-[#FAFAFA]">
                Skor Kredit On-Chain &amp; Fasilitas Modal Kerja
              </h2>
            </div>

            <span
              className={`rounded border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider ${
                isEligible
                  ? 'border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]'
                  : 'border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[#F59E0B]'
              }`}
            >
              {isEligible ? 'LAYAK KREDIT (ELIGIBLE)' : 'MIN SKOR 400 DIPERLUKAN'}
            </span>
          </div>

          {/* Credit Score Meter + 3 Verified Cash-Flow Pillars */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
            {/* Score Readout */}
            <div className="flex flex-col justify-between rounded-lg border border-white/[0.06] bg-[#09090B] p-4 sm:col-span-5">
              <div>
                <span className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                  On-Chain Credit Score
                </span>
                <div className="mt-2 flex items-baseline gap-1.5 font-mono tabular-nums">
                  <span
                    className={`text-4xl font-bold tracking-tight ${
                      isEligible ? 'text-[#10B981]' : 'text-[#FAFAFA]'
                    }`}
                  >
                    {creditScore}
                  </span>
                  <span className="text-sm text-[#71717A]">/ 1000</span>
                </div>
              </div>

              <div className="mt-4">
                <div className="h-2 w-full overflow-hidden rounded-full bg-[#18181B]">
                  <div
                    style={{ width: `${Math.min(100, creditScore / 10)}%` }}
                    className={`h-full transition-all duration-500 ${
                      isEligible ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
                    }`}
                  />
                </div>
                <div className="mt-1.5 flex justify-between font-mono text-[10px] text-[#71717A]">
                  <span>0</span>
                  <span>Ambang 400</span>
                  <span>1000</span>
                </div>
              </div>
            </div>

            {/* 3 Verified Cash-Flow Pillars */}
            <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.06] bg-[#09090B] px-4 py-2 text-xs sm:col-span-7">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Total Omzet QRIS Terverifikasi</span>
                <span className="font-mono font-semibold tabular-nums text-[#FAFAFA]">
                  {formatWeiToIDR(totalVolumeWei)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Frekuensi Settlement</span>
                <span className="font-mono tabular-nums text-[#E4E4E7]">
                  {settlementCount} Transaksi
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Kepatuhan Pajak PPh 0,5%</span>
                <span className="font-mono tabular-nums text-[#F59E0B]">
                  {taxCompliancePct.toFixed(0)}% ({formatWeiToIDR(totalTaxPaidWei)})
                </span>
              </div>
            </div>
          </div>

          {/* Credit Line Summary Strip */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5">
              <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Plafon Maksimal (30%)
              </div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#FAFAFA]">
                {formatWeiToIDR(maxCreditLimitWei)}
              </div>
            </div>

            <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5">
              <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Sisa Plafon Tersedia
              </div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#10B981]">
                {formatWeiToIDR(availableBorrowWei)}
              </div>
            </div>

            <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5">
              <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Utang Aktif (+2% Fee)
              </div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F59E0B]">
                {formatWeiToIDR(activeDebtWei)}
              </div>
            </div>
          </div>

          {/* Draw Working Capital Controls */}
          <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-4">
            <div className="mb-2 flex items-center justify-between">
              <label className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                Nominal Pencairan Modal Kerja (IDR)
              </label>
              <span className="font-mono text-[10px] text-[#71717A]">Biaya Fasilitas Tetap 2,0%</span>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <div className="relative flex-1">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-sm text-[#71717A]">
                  Rp
                </span>
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={drawInput}
                  onChange={(e) => setDrawInput(e.target.value)}
                  placeholder={availableBorrowNum > 0 ? String(Math.floor(availableBorrowNum)) : '50000'}
                  disabled={isDrawingCredit}
                  className={`w-full rounded-lg border bg-[#111113] py-2.5 pl-10 pr-3.5 font-mono text-sm font-semibold tabular-nums text-[#FAFAFA] outline-none transition-colors ${
                    drawValidation.error
                      ? 'border-rose-500/60 focus:border-rose-500'
                      : 'border-white/[0.1] focus:border-[#10B981]'
                  }`}
                />
              </div>

              <button
                type="button"
                disabled={isDrawingCredit || !drawValidation.isValid}
                onClick={handleDrawCredit}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-[#10B981] px-5 py-2.5 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#34D399] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isDrawingCredit ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Mencairkan...</span>
                  </>
                ) : (
                  <span>Cairkan Modal Kerja (Gasless)</span>
                )}
              </button>
            </div>

            {drawValidation.error && (
              <p className="mt-1.5 text-[11px] text-rose-400">{drawValidation.error}</p>
            )}

            <div className="mt-2.5 flex gap-1.5">
              {[0.25, 0.5, 1].map((pct) => {
                const val = Math.floor(availableBorrowNum * pct);
                return (
                  <button
                    key={pct}
                    type="button"
                    disabled={isDrawingCredit || availableBorrowNum <= 0}
                    onClick={() => setDrawInput(String(val > 0 ? val : availableBorrowNum))}
                    className="rounded border border-white/[0.08] bg-[#111113] px-2.5 py-1 font-mono text-[11px] text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA] disabled:opacity-40"
                  >
                    {pct === 1 ? '100% Plafon' : `${pct * 100}% Plafon`}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 15% Auto-Repayment Progress Bar */}
          <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-4">
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
              <span className="uppercase tracking-wider text-[#A1A1AA]">
                Progres Auto-Repayment (Potongan 15% QRIS)
              </span>
              <span className={activeDebtWei > 0n ? 'text-[#F59E0B]' : 'text-[#10B981]'}>
                {activeDebtWei > 0n
                  ? `${repaymentProgressPct.toFixed(1)}% Terbayar`
                  : 'Tidak Ada Utang Aktif'}
              </span>
            </div>

            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[#18181B]">
              <div
                style={{ width: `${repaymentProgressPct}%` }}
                className="h-full bg-[#10B981] transition-all duration-500"
              />
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[#71717A]">
              <span>
                Siklus Terbayar: {formatWeiToIDR(cycleRepaidWei)} / {formatWeiToIDR(cycleOriginDebtWei)}
              </span>
              <span>Kumulatif Cicilan Lunas: {formatWeiToIDR(totalRepaidTelemetryWei)}</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
