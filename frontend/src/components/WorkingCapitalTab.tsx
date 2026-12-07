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

  const [capInput, setCapInput] = useState<string>('100000');
  const [sweepEnabled, setSweepEnabled] = useState<boolean>(true);
  const [hasInitializedForm, setHasInitializedForm] = useState<boolean>(false);
  const [isSavingSweep, setIsSavingSweep] = useState<boolean>(false);

  const [drawInput, setDrawInput] = useState<string>('');
  const [isDrawingCredit, setIsDrawingCredit] = useState<boolean>(false);

  const contractsReady =
    isConfiguredAddress(ENV.contracts.mockIdrx) &&
    isConfiguredAddress(ENV.contracts.merchantAccount7702) &&
    isConfiguredAddress(merchantAddress);

  const { data: merchantCode, refetch: refetchCode } = useBytecode({
    address: merchantAddress,
    chainId: baseSepolia.id,
    query: { enabled: contractsReady },
  });

  const expectedDelegationCode = `0xef0100${ENV.contracts.merchantAccount7702.slice(2).toLowerCase()}`;
  const isDelegated = Boolean(
    merchantCode && merchantCode.toLowerCase().startsWith(expectedDelegationCode)
  );

  const { data: onChainCreditLine } = useReadContract({
    address: ENV.contracts.merchantAccount7702,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'activeCreditLine',
    chainId: baseSepolia.id,
    query: { enabled: contractsReady },
  });

  const resolvedCreditLineAddress: Address | null = isConfiguredAddress(
    ENV.contracts.merchantCreditLine
  )
    ? ENV.contracts.merchantCreditLine
    : isConfiguredAddress(relayerCreditLineAddress)
      ? relayerCreditLineAddress
      : isConfiguredAddress(onChainCreditLine)
        ? onChainCreditLine
        : null;

  const { data: operationalWei = 0n, refetch: refetchOpEx } = useReadContract({
    address: ENV.contracts.mockIdrx,
    abi: MOCK_IDRX_ABI,
    functionName: 'balanceOf',
    args: [merchantAddress],
    chainId: baseSepolia.id,
    query: { enabled: contractsReady, refetchInterval: 8_000 },
  });

  const { data: sweepConfig, refetch: refetchSweepConfig } = useReadContract({
    address: merchantAddress,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'getSweepConfig',
    chainId: baseSepolia.id,
    query: { enabled: contractsReady && isDelegated, refetchInterval: 8_000 },
  });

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
  const availableBorrowWei = loanSummary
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
    const targetCap =
      onChainSweepEnabled && configuredCapNum > 0
        ? configuredCapNum
        : Number(capInput.replace(/[^0-9]/g, '')) || 0;
    if (targetCap <= 0) return 0;
    return Math.min(100, (operationalNum / targetCap) * 100);
  }, [onChainSweepEnabled, configuredCapNum, capInput, operationalNum]);

  const repaymentProgressPct = useMemo(() => {
    if (cycleOriginDebtWei <= 0n) return 0;
    const originNum = Number(formatUnits(cycleOriginDebtWei, 18));
    const repaidNum = Number(formatUnits(cycleRepaidWei, 18));
    if (originNum <= 0) return 0;
    return Math.min(100, (repaidNum / originNum) * 100);
  }, [cycleOriginDebtWei, cycleRepaidWei]);

  const drawValidation = useMemo(() => {
    const cleaned = drawInput.replace(/[^0-9.]/g, '');
    const num = Number(cleaned);
    if (!cleaned) return { num: 0, error: null, isValid: false };
    if (!Number.isFinite(num) || num <= 0) {
      return { num: 0, error: 'Tulis nominal pencairan lebih dari Rp 0.', isValid: false };
    }
    if (!isEligible) {
      return {
        num,
        error: 'Skor kredit belum mencapai batas kelayakan minimum (400 dari 1000).',
        isValid: false,
      };
    }
    if (num > availableBorrowNum) {
      return {
        num,
        error: `Nominal melebihi sisa plafon tersedia (${formatWeiToIDR(availableBorrowWei)}).`,
        isValid: false,
      };
    }
    return { num, error: null, isValid: true };
  }, [drawInput, isEligible, availableBorrowNum, availableBorrowWei]);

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
        throw new Error(payload.error || 'Gagal menyimpan aturan sapuan otomatis.');
      }

      setBanner({
        type: 'success',
        title: `Aturan sapuan otomatis diperbarui (${payload.data.autoSweepEnabled ? 'aktif' : 'nonaktif'})`,
        detail: `Plafon kas operasional ditetapkan pada ${formatIDR(payload.data.opexCapIDR, false)} melalui tanda tangan EIP-712 tanpa gas.`,
        txUrl: payload.data.explorerUrl,
      });

      refreshAll();
      onActionSuccess();
    } catch (err) {
      setBanner({
        type: 'error',
        title: 'Gagal menyimpan aturan sapuan kas',
        detail: err instanceof Error ? err.message : 'Koneksi ke Backend Relayer gagal.',
      });
    } finally {
      setIsSavingSweep(false);
    }
  }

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
        title: `Modal kerja ${formatIDR(payload.data.principalDrawnIDR, false)} cair ke EOA`,
        detail: `Kewajiban berjalan saat ini: ${formatIDR(payload.data.activeDebtAfterIDR)} (termasuk biaya tetap 2,0%). Cicilan 15% dipotong otomatis dari pembayaran berikutnya.`,
        txUrl: payload.data.explorerUrl,
      });

      setDrawInput('');
      refreshAll();
      onActionSuccess();
    } catch (err) {
      setBanner({
        type: 'error',
        title: 'Pencairan modal kerja gagal',
        detail: err instanceof Error ? err.message : 'Koneksi ke Backend Relayer gagal.',
      });
    } finally {
      setIsDrawingCredit(false);
    }
  }

  return (
    <div className="space-y-10">
      {/* Status Banner */}
      {banner && (
        <div role="status" className="kora-panel flex items-start justify-between gap-4 p-5">
          <div className="flex items-start gap-3">
            {banner.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--action)]" />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            )}
            <div>
              <p className="text-[16px] font-medium text-[var(--ink)]">{banner.title}</p>
              <p className="mt-1 text-[15px] text-[var(--c-text)]">{banner.detail}</p>
              {banner.txUrl && (
                <a
                  href={banner.txUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="kora-link mt-3"
                >
                  <span>Lihat transaksi di BaseScan</span>
                  <ExternalLink className="h-4 w-4" />
                </a>
              )}
            </div>
          </div>
          <button
            type="button"
            aria-label="Tutup pemberitahuan"
            onClick={() => setBanner(null)}
            className="kora-btn kora-btn--secondary !min-h-[38px] !px-0 w-[38px]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Open Top Header (Directly on Ground · Zero Redundant Box) */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--line)] pb-6">
        <div>
          <h1 className="t-h3">Otomasi sapuan kas dan fasilitas modal kerja</h1>
          <p className="mt-1.5 text-[16px] text-[var(--muted)]">
            Kelola batas saldo operasional harian dan tarik modal kerja berbasis histori omzet QRIS.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {resolvedCreditLineAddress && (
            <span className="font-mono text-[14px] tabular-nums text-[var(--muted)]">
              Cadangan pool: {formatWeiToIDR(poolLiquidityWei, false)} (
              {shortenAddress(resolvedCreditLineAddress, 4)})
            </span>
          )}
          <button
            type="button"
            onClick={refreshAll}
            className="kora-btn kora-btn--secondary !px-4 text-[14px]"
          >
            <RefreshCw className={`h-4 w-4 ${isFetchingProfile ? 'animate-spin' : ''}`} />
            <span>Segarkan data</span>
          </button>
        </div>
      </div>

      {/* 12-Column Split: Each Side Is Strictly 1 Surface Panel (Zero Nested Sub-Cards!) */}
      <div className="kora-grid items-start gap-y-8">
        {/* =============================================================== */}
        {/* LEFT 5 COLUMNS: PROGRAMMABLE OPEX CAP & AUTO-SWEEP              */}
        {/* =============================================================== */}
        <section
          aria-labelledby="sweep-panel-h"
          className="kora-panel flex flex-col justify-between p-6 sm:p-8 lg:col-span-5"
        >
          <div>
            <div className="flex items-start justify-between gap-4 border-b border-[var(--line)] pb-5">
              <div>
                <p className="t-label">Aturan kas otomatis</p>
                <h2 id="sweep-panel-h" className="t-card-title mt-1">
                  Plafon kas cair dan sapuan ke sIDRX
                </h2>
              </div>

              <button
                type="button"
                role="switch"
                aria-label="Aktifkan sapuan otomatis kelebihan kas"
                aria-checked={sweepEnabled}
                onClick={() => setSweepEnabled((v) => !v)}
                className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  sweepEnabled
                    ? 'border-[var(--action)] bg-[var(--action)]'
                    : 'border-[var(--line-strong)] bg-[var(--g-main)]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full transition-transform ${
                    sweepEnabled
                      ? 'translate-x-6 bg-[var(--action-ink)]'
                      : 'translate-x-1 bg-[var(--muted)]'
                  }`}
                />
              </button>
            </div>

            <p className="mt-4 text-[16px] leading-[1.6] text-[var(--c-text)]">
              Saat saldo kas di EOA telah menyentuh batas plafon, alokasi 20% dari pembayaran
              berikutnya langsung disetor ke brankas berbunga sIDRX.
            </p>

            {/* OpEx Cap Input */}
            <div className="mt-6">
              <div className="mb-2 flex items-center justify-between">
                <label htmlFor="opex-cap-input" className="kora-field-label !mb-0">
                  Batas maksimum kas cair (Rupiah)
                </label>
                <span className="font-mono text-[13px] tabular-nums text-[var(--muted)]">
                  Aktif: {onChainSweepEnabled ? formatWeiToIDR(onChainOpexCapWei, false) : 'Mati'}
                </span>
              </div>

              <div className="relative">
                <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-mono text-[16px] text-[var(--muted)]">
                  Rp
                </span>
                <input
                  id="opex-cap-input"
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
                  className="kora-input !pl-12 font-mono !text-[18px] font-medium tabular-nums"
                />
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                {CAP_PRESETS.map((preset) => {
                  const active = Number(capInput.replace(/[^0-9]/g, '')) === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCapInput(String(preset))}
                      className={`min-h-[38px] rounded-[var(--r-btn)] px-3 font-mono text-[13px] tabular-nums transition-colors ${
                        active
                          ? 'bg-[var(--ink)] font-medium text-[var(--g-main)]'
                          : 'border border-[var(--line-strong)] text-[var(--c-text)] hover:border-[var(--ink)]'
                      }`}
                    >
                      {formatIDR(preset, false)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Utilization & Ruled Stats (Directly inside panel, zero sub-box) */}
            <div className="mt-7 border-t border-[var(--line)] pt-5">
              <div className="flex items-center justify-between text-[14px]">
                <span className="text-[var(--muted)]">Pengisian plafon kas saat ini</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink)]">
                  {capUtilizationPct.toFixed(0)}%
                </span>
              </div>
              <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[var(--g-main)]">
                <div
                  style={{ width: `${capUtilizationPct}%` }}
                  className={`h-full transition-all duration-300 ${
                    capUtilizationPct >= 100 ? 'bg-[var(--action)]' : 'bg-[var(--ink)]'
                  }`}
                />
              </div>

              <dl className="kora-rows mt-4">
                <div className="flex items-center justify-between py-3">
                  <dt className="text-[15px] text-[var(--muted)]">Saldo kas cair saat ini</dt>
                  <dd className="font-mono text-[15px] tabular-nums text-[var(--ink)]">
                    {formatWeiToIDR(operationalWei)}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-3">
                  <dt className="text-[15px] text-[var(--muted)]">Total tersapu ke sIDRX</dt>
                  <dd className="font-mono text-[15px] font-medium tabular-nums text-[var(--action)]">
                    +{formatWeiToIDR(totalSweptWei)}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          <button
            type="button"
            disabled={isSavingSweep}
            onClick={() => void handleSaveSweepConfig()}
            className="kora-btn kora-btn--ink mt-6 w-full"
          >
            {isSavingSweep ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Menyimpan aturan via EIP-712...</span>
              </>
            ) : (
              <span>Simpan aturan sapuan kas</span>
            )}
          </button>
        </section>

        {/* =============================================================== */}
        {/* RIGHT 7 COLUMNS: ON-CHAIN CREDIT SCORE & WORKING CAPITAL LINE   */}
        {/* =============================================================== */}
        <section
          aria-labelledby="credit-panel-h"
          className="kora-panel p-6 sm:p-8 lg:col-span-7"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--line)] pb-5">
            <div>
              <p className="t-label">Penilaian kredit arus kas on-chain</p>
              <h2 id="credit-panel-h" className="t-card-title mt-1">
                Skor kelayakan dan penarikan modal kerja
              </h2>
            </div>

            <span
              className={`font-mono text-[13px] font-medium tabular-nums ${
                isEligible ? 'text-[var(--action)]' : 'text-[#E5A024]'
              }`}
            >
              {isEligible ? 'Memenuhi syarat kredit' : 'Minimum skor 400 diperlukan'}
            </span>
          </div>

          {/* Score + 3 Cash-Flow Pillars (Divided cleanly by hairlines, zero nested boxes) */}
          <div className="mt-6 grid grid-cols-1 gap-8 border-b border-[var(--line)] pb-6 sm:grid-cols-12 sm:gap-0 sm:divide-x sm:divide-[var(--line)]">
            <div className="flex flex-col justify-between sm:col-span-5 sm:pr-6">
              <div>
                <p className="t-label">Skor kredit merchant</p>
                <p className="mt-2 flex items-baseline gap-2 font-mono tabular-nums">
                  <span
                    className={`text-[42px] font-medium leading-none tracking-[-0.035em] ${
                      isEligible ? 'text-[var(--action)]' : 'text-[var(--ink)]'
                    }`}
                  >
                    {creditScore}
                  </span>
                  <span className="text-[15px] text-[var(--muted)]">/ 1000</span>
                </p>
              </div>

              <div className="mt-6">
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--g-main)]">
                  <div
                    style={{ width: `${Math.min(100, creditScore / 10)}%` }}
                    className={`h-full transition-all duration-300 ${
                      isEligible ? 'bg-[var(--action)]' : 'bg-[#E5A024]'
                    }`}
                  />
                </div>
                <div className="mt-2 flex justify-between font-mono text-[13px] tabular-nums text-[var(--muted)]">
                  <span>0</span>
                  <span>Batas 400</span>
                  <span>1000</span>
                </div>
              </div>
            </div>

            <dl className="kora-rows sm:col-span-7 sm:pl-6">
              <div className="flex items-center justify-between py-2.5 first:pt-0">
                <dt className="text-[15px] text-[var(--muted)]">Omzet QRIS terverifikasi</dt>
                <dd className="font-mono text-[15px] font-medium tabular-nums text-[var(--ink)]">
                  {formatWeiToIDR(totalVolumeWei)}
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[15px] text-[var(--muted)]">Jumlah penyelesaian</dt>
                <dd className="font-mono text-[15px] tabular-nums text-[var(--c-text)]">
                  {settlementCount} transaksi
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5 last:border-b-0 last:pb-0">
                <dt className="text-[15px] text-[var(--muted)]">Kepatuhan PPh 0,5%</dt>
                <dd className="font-mono text-[15px] tabular-nums text-[#E5A024]">
                  {taxCompliancePct.toFixed(0)}% ({formatWeiToIDR(totalTaxPaidWei)})
                </dd>
              </div>
            </dl>
          </div>

          {/* 3-Column Facility Summary (Divided by 1px vertical rules, zero mini-cards) */}
          <div className="grid grid-cols-1 gap-4 border-b border-[var(--line)] py-6 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-[var(--line)]">
            <div className="sm:pr-5">
              <p className="t-label">Plafon maksimal (30%)</p>
              <p className="mt-1.5 font-mono text-[18px] font-medium tabular-nums text-[var(--ink)]">
                {formatWeiToIDR(maxCreditLimitWei)}
              </p>
            </div>
            <div className="sm:px-5">
              <p className="t-label">Sisa plafon tersedia</p>
              <p className="mt-1.5 font-mono text-[18px] font-medium tabular-nums text-[var(--action)]">
                {formatWeiToIDR(availableBorrowWei)}
              </p>
            </div>
            <div className="sm:pl-5">
              <p className="t-label">Kewajiban aktif (+2% biaya)</p>
              <p className="mt-1.5 font-mono text-[18px] font-medium tabular-nums text-[#E5A024]">
                {formatWeiToIDR(activeDebtWei)}
              </p>
            </div>
          </div>

          {/* Draw Working Capital Form */}
          <div className="border-b border-[var(--line)] py-6">
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor="credit-draw-input" className="kora-field-label !mb-0">
                Nominal pencairan modal kerja (Rupiah)
              </label>
              <span className="text-[13px] text-[var(--muted)]">Biaya fasilitas tetap 2,0%</span>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-mono text-[16px] text-[var(--muted)]">
                  Rp
                </span>
                <input
                  id="credit-draw-input"
                  type="number"
                  min="1"
                  step="any"
                  aria-invalid={Boolean(drawValidation.error)}
                  value={drawInput}
                  onChange={(e) => setDrawInput(e.target.value)}
                  placeholder={
                    availableBorrowNum > 0 ? String(Math.floor(availableBorrowNum)) : '50000'
                  }
                  disabled={isDrawingCredit}
                  className="kora-input !pl-12 font-mono tabular-nums"
                />
              </div>

              <button
                type="button"
                disabled={isDrawingCredit || !drawValidation.isValid}
                onClick={() => void handleDrawCredit()}
                className="kora-btn kora-btn--primary shrink-0"
              >
                {isDrawingCredit ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Mencairkan...</span>
                  </>
                ) : (
                  <span>Cairkan modal kerja</span>
                )}
              </button>
            </div>

            {drawValidation.error && (
              <p className="mt-2 text-[13px] text-rose-400">{drawValidation.error}</p>
            )}

            <div className="mt-3 flex flex-wrap gap-2">
              {[0.25, 0.5, 1].map((pct) => {
                const val = Math.floor(availableBorrowNum * pct);
                return (
                  <button
                    key={pct}
                    type="button"
                    disabled={isDrawingCredit || availableBorrowNum <= 0}
                    onClick={() => setDrawInput(String(val > 0 ? val : availableBorrowNum))}
                    className="min-h-[38px] rounded-[var(--r-btn)] border border-[var(--line-strong)] px-3 font-mono text-[13px] tabular-nums text-[var(--c-text)] hover:border-[var(--ink)] disabled:opacity-40"
                  >
                    {pct === 1 ? '100% plafon' : `${pct * 100}% plafon`}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 15% Auto-Repayment Progress Row */}
          <div className="pt-6">
            <div className="flex items-center justify-between text-[14px]">
              <span className="font-medium text-[var(--ink)]">
                Pelunasan otomatis (potongan 15% tiap pembayaran masuk)
              </span>
              <span
                className={`font-mono tabular-nums ${
                  activeDebtWei > 0n ? 'text-[#E5A024]' : 'text-[var(--action)]'
                }`}
              >
                {activeDebtWei > 0n
                  ? `${repaymentProgressPct.toFixed(1)}% terbayar`
                  : 'Tidak ada kewajiban aktif'}
              </span>
            </div>

            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--g-main)]">
              <div
                style={{ width: `${repaymentProgressPct}%` }}
                className="h-full bg-[var(--action)] transition-all duration-300"
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[13px] tabular-nums text-[var(--muted)]">
              <span>
                Siklus berjalan: {formatWeiToIDR(cycleRepaidWei)} /{' '}
                {formatWeiToIDR(cycleOriginDebtWei)}
              </span>
              <span>Total lunas historis: {formatWeiToIDR(totalRepaidTelemetryWei)}</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
