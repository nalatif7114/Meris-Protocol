import { useEffect, useMemo, useState } from 'react';
import { useBytecode, usePublicClient, useReadContract, useReadContracts } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { formatUnits, type Address } from 'viem';
import {
  Clock,
  ExternalLink,
  Landmark,
  Lock,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import {
  AUTO_SPLIT_EXECUTED_EVENT,
  IDRX_SAVINGS_VAULT_ABI,
  MERCHANT_ACCOUNT_7702_ABI,
  MOCK_IDRX_ABI,
  TAX_ESCROW_VAULT_ABI,
} from '../config/abis';
import { ENV, getBaseScanTxUrl, isConfiguredAddress } from '../config/wagmi';
import type { SplitTransactionItem } from '../types/kora';
import { formatCountdown, formatIDR, formatWeiToIDR, shortenAddress } from '../utils/format';

interface VaultDashboardTabProps {
  merchantAddress: Address;
  sessionTransactions: SplitTransactionItem[];
  refreshTrigger: number;
}

export function VaultDashboardTab({
  merchantAddress,
  sessionTransactions,
  refreshTrigger,
}: VaultDashboardTabProps) {
  const publicClient = usePublicClient({ chainId: baseSepolia.id });
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [onChainLogs, setOnChainLogs] = useState<SplitTransactionItem[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);

  const contractsReady =
    isConfiguredAddress(ENV.contracts.mockIdrx) &&
    isConfiguredAddress(ENV.contracts.taxEscrowVault) &&
    isConfiguredAddress(ENV.contracts.idrxSavingsVault) &&
    isConfiguredAddress(merchantAddress);

  // Detik countdown real-time untuk pembukaan kunci pajak 30 hari
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Cek apakah EOA merchant sudah memiliki designator delegasi EIP-7702 (`0xef0100...`)
  const { data: merchantCode, refetch: refetchCode } = useBytecode({
    address: merchantAddress,
    chainId: baseSepolia.id,
    query: { enabled: contractsReady },
  });

  const isDelegated7702 = Boolean(
    merchantCode &&
      merchantCode.toLowerCase().startsWith(`0xef0100${ENV.contracts.merchantAccount7702.slice(2).toLowerCase()}`)
  );

  // Batch Multicall Real-Time dari Base Sepolia
  const {
    data: multicallData,
    isFetching,
    refetch: refetchBalances,
  } = useReadContracts({
    contracts: [
      {
        address: ENV.contracts.mockIdrx,
        abi: MOCK_IDRX_ABI,
        functionName: 'balanceOf',
        args: [merchantAddress],
        chainId: baseSepolia.id,
      },
      {
        address: ENV.contracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'balanceOf',
        args: [merchantAddress],
        chainId: baseSepolia.id,
      },
      {
        address: ENV.contracts.idrxSavingsVault,
        abi: IDRX_SAVINGS_VAULT_ABI,
        functionName: 'totalYieldDistributed',
        chainId: baseSepolia.id,
      },
      {
        address: ENV.contracts.taxEscrowVault,
        abi: TAX_ESCROW_VAULT_ABI,
        functionName: 'merchantLockedBalance',
        args: [merchantAddress],
        chainId: baseSepolia.id,
      },
      {
        address: ENV.contracts.taxEscrowVault,
        abi: TAX_ESCROW_VAULT_ABI,
        functionName: 'claimableTaxBalance',
        args: [merchantAddress],
        chainId: baseSepolia.id,
      },
      {
        address: ENV.contracts.taxEscrowVault,
        abi: TAX_ESCROW_VAULT_ABI,
        functionName: 'merchantCycleCount',
        args: [merchantAddress],
        chainId: baseSepolia.id,
      },
      {
        address: ENV.contracts.taxEscrowVault,
        abi: TAX_ESCROW_VAULT_ABI,
        functionName: 'nextUnsettledCycle',
        args: [merchantAddress],
        chainId: baseSepolia.id,
      },
    ],
    query: {
      enabled: contractsReady,
      refetchInterval: 8_000,
    },
  });

  const operationalWei = (multicallData?.[0]?.result as bigint | undefined) ?? 0n;
  const savingsShares = (multicallData?.[1]?.result as bigint | undefined) ?? 0n;
  const protocolTotalYieldWei = (multicallData?.[2]?.result as bigint | undefined) ?? 0n;
  const taxLockedWei = (multicallData?.[3]?.result as bigint | undefined) ?? 0n;
  const taxClaimableWei = (multicallData?.[4]?.result as bigint | undefined) ?? 0n;
  const taxCycleCount = (multicallData?.[5]?.result as bigint | undefined) ?? 0n;
  const nextUnsettledCycleId = (multicallData?.[6]?.result as bigint | undefined) ?? 0n;

  // Konversi ERC-4626 shares -> total aset IDRX riil (termasuk yield harian yang masuk)
  const { data: savingsAssetsWei = 0n, refetch: refetchSavingsAssets } = useReadContract({
    address: ENV.contracts.idrxSavingsVault,
    abi: IDRX_SAVINGS_VAULT_ABI,
    functionName: 'convertToAssets',
    args: [savingsShares],
    chainId: baseSepolia.id,
    query: {
      enabled: contractsReady && savingsShares > 0n,
      refetchInterval: 8_000,
    },
  });

  // Baca detail siklus pajak aktif untuk menampilkan countdown tanggal buka kunci SPT
  const hasActiveTaxCycle = taxCycleCount > 0n && nextUnsettledCycleId < taxCycleCount;
  const { data: activeTaxCycle, refetch: refetchTaxCycle } = useReadContract({
    address: ENV.contracts.taxEscrowVault,
    abi: TAX_ESCROW_VAULT_ABI,
    functionName: 'taxCycles',
    args: [merchantAddress, nextUnsettledCycleId],
    chainId: baseSepolia.id,
    query: {
      enabled: contractsReady && hasActiveTaxCycle,
      refetchInterval: 15_000,
    },
  });

  // Statistik pokok setoran tabungan dari ERC-7201 storage di EOA merchant (jika sudah terdelegasi)
  const { data: accountingStats, refetch: refetchAccounting } = useReadContract({
    address: merchantAddress,
    abi: MERCHANT_ACCOUNT_7702_ABI,
    functionName: 'getAccountingStats',
    chainId: baseSepolia.id,
    query: {
      enabled: contractsReady && isDelegated7702,
      refetchInterval: 8_000,
    },
  });

  // Refresh otomatis setiap kali simulasi pembayaran di Tab 1 selesai
  useEffect(() => {
    if (refreshTrigger > 0) {
      void refetchCode();
      void refetchBalances();
      void refetchSavingsAssets();
      void refetchTaxCycle();
      void refetchAccounting();
      void fetchOnChainSplitLogs();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTrigger]);

  // Tarik event on-chain `AutoSplitExecuted` langsung dari Base Sepolia (5000 blok terakhir)
  async function fetchOnChainSplitLogs() {
    if (!publicClient || !contractsReady) return;
    setIsLoadingLogs(true);
    try {
      const latestBlock = await publicClient.getBlockNumber();
      const fromBlock = latestBlock > 5000n ? latestBlock - 5000n : 0n;

      const logs = await publicClient.getLogs({
        address: merchantAddress,
        event: AUTO_SPLIT_EXECUTED_EVENT,
        fromBlock,
        toBlock: latestBlock,
      });

      const mapped: SplitTransactionItem[] = logs
        .slice()
        .reverse()
        .map((log) => ({
          id: `${log.transactionHash}-${log.logIndex}`,
          merchantAddress,
          relayerAddress: log.args.executor ?? merchantAddress,
          splitTxHash: log.transactionHash,
          txType: 'onchain',
          explorerUrls: {
            splitTx: getBaseScanTxUrl(log.transactionHash),
          },
          breakdown: {
            grossIDR: formatUnits(log.args.grossAmount ?? 0n, 18),
            taxPPhIDR: formatUnits(log.args.taxAmount ?? 0n, 18),
            savingsYieldIDR: formatUnits(log.args.savingsAmount ?? 0n, 18),
            operationalIDR: formatUnits(log.args.operationalRetained ?? 0n, 18),
            vaultSharesMinted: formatUnits(log.args.vaultSharesMinted ?? 0n, 21),
            bps: { tax: 50, operational: 2000, savings: 7950 },
          },
          timestamp: `Block #${log.blockNumber.toString()}`,
        }));

      setOnChainLogs(mapped);
    } catch {
      // Abaikan jika RPC membatasi rentang getLogs; tetap tampilkan log dari Relayer API
    } finally {
      setIsLoadingLogs(false);
    }
  }

  useEffect(() => {
    void fetchOnChainSplitLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchantAddress, contractsReady]);

  // Gabungkan transaksi dari Relayer API & on-chain logs tanpa duplikasi hash
  const mergedTransactions = useMemo(() => {
    const byHash = new Map<string, SplitTransactionItem>();
    for (const tx of sessionTransactions) {
      byHash.set(tx.splitTxHash.toLowerCase(), tx);
    }
    for (const tx of onChainLogs) {
      if (!byHash.has(tx.splitTxHash.toLowerCase())) {
        byHash.set(tx.splitTxHash.toLowerCase(), tx);
      }
    }
    return Array.from(byHash.values());
  }, [sessionTransactions, onChainLogs]);

  // Hitung estimasi yield harian + yield aktual yang sudah diperoleh merchant
  const savingsNumeric = Number(formatUnits(savingsAssetsWei, 18));
  const estimatedDailyYieldIDR = (savingsNumeric * (ENV.estimatedApyPercent / 100)) / 365;
  const principalDepositedWei = accountingStats ? accountingStats[2] : 0n;
  const realizedYieldWei = savingsAssetsWei > principalDepositedWei ? savingsAssetsWei - principalDepositedWei : 0n;

  const unlockTimestamp = activeTaxCycle ? activeTaxCycle[2] : 0n;
  const taxCountdown = formatCountdown(unlockTimestamp, nowMs);

  const totalPortfolioWei = operationalWei + savingsAssetsWei + taxLockedWei;

  function handleManualRefresh() {
    void refetchCode();
    void refetchBalances();
    void refetchSavingsAssets();
    void refetchTaxCycle();
    void refetchAccounting();
    void fetchOnChainSplitLogs();
  }

  return (
    <div className="space-y-6">
      {/* Banner Ringkasan Total Kekayaan & Status EIP-7702 */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Total Aset Terkelola Kora-PayFi (Live Base Sepolia)
          </p>
          <p className="mt-1 font-mono text-3xl font-extrabold text-white">
            {formatWeiToIDR(totalPortfolioWei)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium ${
              isDelegated7702
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
            {isDelegated7702 ? 'EIP-7702 Aktif (ERC-7201 Isolated)' : 'EOA Belum Terdelegasi EIP-7702'}
          </div>

          <button
            type="button"
            onClick={handleManualRefresh}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching || isLoadingLogs ? 'animate-spin' : ''}`} />
            Sinkronkan RPC
          </button>
        </div>
      </div>

      {/* 3 Kartu Brankas Keuangan UMKM */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {/* KARTU 1: Saldo Operasional (20%) */}
        <div className="relative overflow-hidden rounded-2xl border border-sky-500/30 bg-slate-900/90 p-6 shadow-xl">
          <div className="flex items-center justify-between">
            <span className="rounded-lg bg-sky-500/15 p-2.5 text-sky-400">
              <Wallet className="h-5 w-5" />
            </span>
            <span className="rounded-full bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-300">
              Alokasi 20%
            </span>
          </div>
          <h3 className="mt-4 text-sm font-medium text-slate-400">Saldo Operasional Cair (EOA)</h3>
          <p className="mt-1 font-mono text-2xl font-bold text-white">{formatWeiToIDR(operationalWei)}</p>
          <p className="mt-3 text-xs text-slate-400">
            Tersedia langsung di dompet EOA <span className="font-mono text-slate-300">{shortenAddress(merchantAddress)}</span>{' '}
            untuk belanja bahan baku & operasional harian.
          </p>
        </div>

        {/* KARTU 2: Tabungan Berbunga (79,5%) */}
        <div className="relative overflow-hidden rounded-2xl border border-emerald-500/30 bg-slate-900/90 p-6 shadow-xl">
          <div className="flex items-center justify-between">
            <span className="rounded-lg bg-emerald-500/15 p-2.5 text-emerald-400">
              <TrendingUp className="h-5 w-5" />
            </span>
            <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-300">
              Alokasi 79,5% • ERC-4626
            </span>
          </div>
          <h3 className="mt-4 text-sm font-medium text-slate-400">Tabungan Berbunga (sIDRX Vault)</h3>
          <p className="mt-1 font-mono text-2xl font-bold text-white">{formatWeiToIDR(savingsAssetsWei)}</p>

          <div className="mt-3 space-y-1.5 rounded-xl border border-emerald-500/20 bg-emerald-950/30 p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Estimasi Yield Harian ({ENV.estimatedApyPercent}% p.a.)</span>
              <span className="font-mono font-semibold text-emerald-300">
                +{formatIDR(estimatedDailyYieldIDR)}/hari
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Imbal Hasil On-Chain Terealisasi</span>
              <span className="font-mono text-emerald-200">+{formatWeiToIDR(realizedYieldWei)}</span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>Total Distribusi Yield Vault</span>
              <span className="font-mono">{formatWeiToIDR(protocolTotalYieldWei)}</span>
            </div>
          </div>
        </div>

        {/* KARTU 3: Escrow Pajak PPh 0,5% */}
        <div className="relative overflow-hidden rounded-2xl border border-amber-500/30 bg-slate-900/90 p-6 shadow-xl">
          <div className="flex items-center justify-between">
            <span className="rounded-lg bg-amber-500/15 p-2.5 text-amber-400">
              <Landmark className="h-5 w-5" />
            </span>
            <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-300">
              PPh Final 0,5%
            </span>
          </div>
          <h3 className="mt-4 text-sm font-medium text-slate-400">Escrow Pajak UMKM (Time-Lock)</h3>
          <p className="mt-1 font-mono text-2xl font-bold text-white">{formatWeiToIDR(taxLockedWei)}</p>

          <div className="mt-3 space-y-1.5 rounded-xl border border-amber-500/20 bg-amber-950/30 p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-slate-400">
                <Clock className="h-3.5 w-3.5 text-amber-400" />
                Countdown Buka Kunci SPT
              </span>
              <span
                className={`font-mono font-semibold ${
                  taxCountdown.isUnlocked ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {taxCountdown.label}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-slate-400">
                <Lock className="h-3 w-3" />
                Tanggal Jatuh Tempo (30 Hari)
              </span>
              <span className="font-mono text-slate-200">{taxCountdown.unlockDateFormatted}</span>
            </div>
            {taxClaimableWei > 0n && (
              <div className="flex items-center justify-between text-emerald-300">
                <span>Siap Settle SPT Sekarang</span>
                <span className="font-mono font-semibold">{formatWeiToIDR(taxClaimableWei)}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Tabel Log Transaksi Pembagian Dana + Tautan BaseScan Sepolia */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-white">Log Transaksi Pembagian Dana (Auto-Split)</h3>
            <p className="text-xs text-slate-400">
              Riwayat real-time transaksi QRIS gasless EIP-7702 beserta verifikasi langsung di BaseScan Sepolia.
            </p>
          </div>
          <span className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1 font-mono text-xs text-slate-300">
            {mergedTransactions.length} Transaksi
          </span>
        </div>

        {mergedTransactions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-sm text-slate-400">
            Belum ada transaksi pembagian dana tercatat. Jalankan simulasi pembayaran pada tab{' '}
            <span className="font-semibold text-emerald-400">Kasir QRIS Simulator</span>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="pb-3 font-medium">Waktu / Blok</th>
                  <th className="pb-3 font-medium">Bruto QRIS</th>
                  <th className="pb-3 font-medium text-sky-300">Operasional (20%)</th>
                  <th className="pb-3 font-medium text-emerald-300">Tabungan (79,5%)</th>
                  <th className="pb-3 font-medium text-amber-300">Pajak PPh (0,5%)</th>
                  <th className="pb-3 font-medium">Tipe</th>
                  <th className="pb-3 text-right font-medium">BaseScan Sepolia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {mergedTransactions.map((tx) => (
                  <tr key={tx.splitTxHash} className="transition hover:bg-slate-800/40">
                    <td className="py-3.5 font-mono text-slate-300">
                      {tx.timestamp.startsWith('Block')
                        ? tx.timestamp
                        : new Date(tx.timestamp).toLocaleTimeString('id-ID')}
                    </td>
                    <td className="py-3.5 font-mono font-semibold text-white">
                      {formatIDR(tx.breakdown.grossIDR)}
                    </td>
                    <td className="py-3.5 font-mono text-sky-300">
                      {formatIDR(tx.breakdown.operationalIDR)}
                    </td>
                    <td className="py-3.5 font-mono text-emerald-300">
                      {formatIDR(tx.breakdown.savingsYieldIDR)}
                    </td>
                    <td className="py-3.5 font-mono text-amber-300">
                      {formatIDR(tx.breakdown.taxPPhIDR)}
                    </td>
                    <td className="py-3.5">
                      <span className="inline-flex rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                        {tx.txType === 'eip7702' ? 'EIP-7702' : 'On-Chain'}
                      </span>
                    </td>
                    <td className="py-3.5 text-right">
                      <a
                        href={tx.explorerUrls.splitTx}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-mono text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
                      >
                        {shortenAddress(tx.splitTxHash, 5)}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
