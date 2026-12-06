import { useEffect, useMemo, useState } from 'react';
import {
  useAccount,
  useBytecode,
  usePublicClient,
  useReadContract,
  useReadContracts,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { formatUnits, isAddress, parseUnits, type Address } from 'viem';
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Landmark,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  AUTO_SPLIT_EXECUTED_EVENT,
  IDRX_SAVINGS_VAULT_ABI,
  MERCHANT_ACCOUNT_7702_ABI,
  MOCK_IDRX_ABI,
  TAX_ESCROW_VAULT_ABI,
} from '../config/abis';
import { ENV, getBaseScanTxUrl, isConfiguredAddress } from '../config/wagmi';
import type {
  SimulateYieldResponse,
  SplitTransactionItem,
  WithdrawOperationalResponse,
} from '../types/kora';
import { formatCountdown, formatIDR, formatWeiToIDR, shortenAddress } from '../utils/format';

interface VaultDashboardTabProps {
  merchantAddress: Address;
  sessionTransactions: SplitTransactionItem[];
  refreshTrigger: number;
}

interface ActionNotice {
  type: 'success' | 'error';
  title: string;
  detail: string;
  txUrl?: string;
  secondaryTxUrl?: string;
}

const SAMPLE_SUPPLIER_ADDRESS = '0x000000000000000000000000000000000000dEaD' as Address;

export function VaultDashboardTab({
  merchantAddress,
  sessionTransactions,
  refreshTrigger,
}: VaultDashboardTabProps) {
  const { address: connectedAddress, isConnected } = useAccount();
  const publicClient = usePublicClient({ chainId: baseSepolia.id });
  const { writeContractAsync, data: walletTxHash, isPending: isWalletSigning } = useWriteContract();
  const { isLoading: isWalletTxConfirming, isSuccess: isWalletTxConfirmed } =
    useWaitForTransactionReceipt({ hash: walletTxHash });

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [onChainLogs, setOnChainLogs] = useState<SplitTransactionItem[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);

  // State aksi interaktif Stage 3
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);
  const [isSimulatingYield, setIsSimulatingYield] = useState(false);

  // Modal: Kirim Dana Operasional (Gasless)
  const [showOperationalModal, setShowOperationalModal] = useState(false);
  const [opRecipient, setOpRecipient] = useState<string>('');
  const [opAmountInput, setOpAmountInput] = useState<string>('');
  const [isSendingOperational, setIsSendingOperational] = useState(false);

  // Modal: Tarik Tabungan ERC-4626
  const [showSavingsModal, setShowSavingsModal] = useState(false);
  const [savingsWithdrawMode, setSavingsWithdrawMode] = useState<'withdraw' | 'redeem'>('redeem');
  const [savingsWithdrawInput, setSavingsWithdrawInput] = useState<string>('');

  const contractsReady =
    isConfiguredAddress(ENV.contracts.mockIdrx) &&
    isConfiguredAddress(ENV.contracts.taxEscrowVault) &&
    isConfiguredAddress(ENV.contracts.idrxSavingsVault) &&
    isConfiguredAddress(merchantAddress);

  const isConnectedAsMerchant =
    isConnected &&
    connectedAddress !== undefined &&
    connectedAddress.toLowerCase() === merchantAddress.toLowerCase();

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
      merchantCode
        .toLowerCase()
        .startsWith(`0xef0100${ENV.contracts.merchantAccount7702.slice(2).toLowerCase()}`)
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
      {
        address: ENV.contracts.taxEscrowVault,
        abi: TAX_ESCROW_VAULT_ABI,
        functionName: 'resolveSettlementRecipient',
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
  const taxSettlementRecipient =
    (multicallData?.[7]?.result as Address | undefined) ?? merchantAddress;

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

  // Baca detail siklus pajak aktif untuk menampilkan cycleId, nominal, dan countdown tanggal buka kunci SPT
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

  function refreshAllOnChainData() {
    void refetchCode();
    void refetchBalances();
    void refetchSavingsAssets();
    void refetchTaxCycle();
    void refetchAccounting();
    void fetchOnChainSplitLogs();
  }

  // Refresh otomatis setiap kali simulasi pembayaran di Tab 1 selesai atau tx wallet terkonfirmasi
  useEffect(() => {
    if (refreshTrigger > 0 || isWalletTxConfirmed) {
      refreshAllOnChainData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTrigger, isWalletTxConfirmed]);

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
  const realizedYieldWei =
    savingsAssetsWei > principalDepositedWei ? savingsAssetsWei - principalDepositedWei : 0n;

  const activeCycleAmountWei = activeTaxCycle ? activeTaxCycle[0] : 0n;
  const unlockTimestamp = activeTaxCycle ? activeTaxCycle[2] : 0n;
  const activeCycleSettled = activeTaxCycle ? activeTaxCycle[3] : false;
  const taxCountdown = formatCountdown(unlockTimestamp, nowMs);
  const canSettleTaxNow =
    hasActiveTaxCycle && !activeCycleSettled && (taxCountdown.isUnlocked || taxClaimableWei > 0n);

  const canWalletSettleTax =
    isConnected &&
    connectedAddress !== undefined &&
    (connectedAddress.toLowerCase() === merchantAddress.toLowerCase() ||
      connectedAddress.toLowerCase() === taxSettlementRecipient.toLowerCase());

  const totalPortfolioWei = operationalWei + savingsAssetsWei + taxLockedWei;

  // =========================================================================
  // HANDLER 1: Simulasikan Distribusi Yield (+Rp 5.000) via Relayer API
  // =========================================================================
  async function handleSimulateYield() {
    setIsSimulatingYield(true);
    setActionNotice(null);
    try {
      const response = await fetch(`${ENV.relayerApiUrl}/api/vault/simulate-yield`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ yieldAmountIDR: 5000 }),
      });

      const payload = (await response.json()) as SimulateYieldResponse;
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal menyimulasikan distribusi yield vault.');
      }

      setActionNotice({
        type: 'success',
        title: `Distribusi Yield +${formatIDR(payload.data.yieldAmountIDR, false)} Berhasil!`,
        detail: `Total aset IDRXSavingsVault naik dari ${formatIDR(payload.data.totalAssetsBeforeIDR)} menjadi ${formatIDR(payload.data.totalAssetsAfterIDR)} (${payload.data.method}).`,
        txUrl: payload.data.explorerUrl,
      });

      refreshAllOnChainData();
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Simulasi Distribusi Yield Gagal',
        detail: error instanceof Error ? error.message : 'Tidak dapat menghubungi Backend Relayer.',
      });
    } finally {
      setIsSimulatingYield(false);
    }
  }

  // =========================================================================
  // HANDLER 2: Kirim Dana Operasional (Gasless) via Relayer API
  // =========================================================================
  async function handleSubmitOperationalTransfer() {
    const cleanedRecipient = opRecipient.trim();
    const cleanedAmount = Number(opAmountInput.replace(/[^0-9.]/g, ''));

    if (!isAddress(cleanedRecipient)) {
      setActionNotice({
        type: 'error',
        title: 'Alamat Penerima Tidak Valid',
        detail: 'Masukkan alamat dompet tujuan Ethereum/Base yang valid (diawali 0x...).',
      });
      return;
    }

    if (!Number.isFinite(cleanedAmount) || cleanedAmount <= 0) {
      setActionNotice({
        type: 'error',
        title: 'Nominal Tidak Valid',
        detail: 'Masukkan nominal pengiriman Rupiah lebih besar dari Rp 0.',
      });
      return;
    }

    setIsSendingOperational(true);
    setActionNotice(null);

    try {
      const response = await fetch(`${ENV.relayerApiUrl}/api/merchant/withdraw-operational`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantAddress,
          toAddress: cleanedRecipient,
          amountIDR: cleanedAmount,
        }),
      });

      const payload = (await response.json()) as WithdrawOperationalResponse;
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal mengirim dana operasional secara gasless.');
      }

      setActionNotice({
        type: 'success',
        title: `Pengiriman Operasional ${formatIDR(payload.data.amountIDR)} Berhasil (Gasless)!`,
        detail: `Terkirim ke ${shortenAddress(payload.data.toAddress, 6)}. Sisa saldo operasional cair: ${formatIDR(payload.data.remainingOperationalIDR)}.`,
        txUrl: payload.data.explorerUrl,
        secondaryTxUrl: payload.data.permitExplorerUrl,
      });

      setShowOperationalModal(false);
      setOpAmountInput('');
      refreshAllOnChainData();
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Pengiriman Operasional Gagal',
        detail: error instanceof Error ? error.message : 'Terjadi kesalahan saat eksekusi Relayer.',
      });
    } finally {
      setIsSendingOperational(false);
    }
  }

  // =========================================================================
  // HANDLER 3: Tarik Tabungan ERC-4626 (`redeem` / `withdraw`) via Wallet
  // =========================================================================
  async function handleWalletSavingsWithdraw() {
    if (!isConnectedAsMerchant) {
      setActionNotice({
        type: 'error',
        title: 'Hubungkan Dompet EOA Merchant',
        detail: `Untuk keamanan non-kustodial, penarikan sIDRX hanya dapat ditandatangani langsung oleh pemilik EOA (${shortenAddress(merchantAddress, 6)}).`,
      });
      return;
    }

    setActionNotice(null);
    try {
      let hash: `0x${string}`;
      if (savingsWithdrawMode === 'redeem') {
        if (savingsShares <= 0n) throw new Error('Saldo shares sIDRX Anda saat ini 0.');
        hash = await writeContractAsync({
          address: ENV.contracts.idrxSavingsVault,
          abi: IDRX_SAVINGS_VAULT_ABI,
          functionName: 'redeem',
          args: [savingsShares, merchantAddress, merchantAddress],
          chainId: baseSepolia.id,
        });
      } else {
        const cleaned = savingsWithdrawInput.replace(/[^0-9.]/g, '');
        if (!cleaned || Number(cleaned) <= 0) {
          throw new Error('Masukkan nominal IDRX yang ingin ditarik dari vault.');
        }
        const assetsWei = parseUnits(cleaned, 18);
        if (assetsWei > savingsAssetsWei) {
          throw new Error('Nominal melebihi total aset tabungan yang dapat ditarik.');
        }
        hash = await writeContractAsync({
          address: ENV.contracts.idrxSavingsVault,
          abi: IDRX_SAVINGS_VAULT_ABI,
          functionName: 'withdraw',
          args: [assetsWei, merchantAddress, merchantAddress],
          chainId: baseSepolia.id,
        });
      }

      setActionNotice({
        type: 'success',
        title: 'Transaksi Penarikan Tabungan ERC-4626 Dikirim!',
        detail: 'Menunggu konfirmasi blok di Base Sepolia. Dana IDRX akan masuk langsung ke EOA merchant.',
        txUrl: getBaseScanTxUrl(hash),
      });
      setShowSavingsModal(false);
      setSavingsWithdrawInput('');
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Penarikan Tabungan Dibatalkan / Gagal',
        detail: error instanceof Error ? error.message : 'Transaksi ditolak di dompet.',
      });
    }
  }

  // =========================================================================
  // HANDLER 4: Setor / Klaim SPT dari TaxEscrowVault (settleTax)
  // =========================================================================
  async function handleSettleTaxCycle() {
    if (!canSettleTaxNow) return;
    if (!canWalletSettleTax) {
      setActionNotice({
        type: 'error',
        title: 'Otorisasi Pemilik Diperlukan',
        detail: `Hubungkan dompet Merchant (${shortenAddress(merchantAddress, 6)}) atau dompet Settlement SPT (${shortenAddress(taxSettlementRecipient, 6)}) untuk mencairkan Siklus #${nextUnsettledCycleId.toString()}.`,
      });
      return;
    }

    setActionNotice(null);
    try {
      const hash = await writeContractAsync({
        address: ENV.contracts.taxEscrowVault,
        abi: TAX_ESCROW_VAULT_ABI,
        functionName: 'settleTax',
        args: [merchantAddress, nextUnsettledCycleId],
        chainId: baseSepolia.id,
      });

      setActionNotice({
        type: 'success',
        title: `Pencairan Pajak SPT Siklus #${nextUnsettledCycleId.toString()} Dikirim!`,
        detail: `Dana pajak akan ditransfer ke alamat settlement ${shortenAddress(taxSettlementRecipient, 6)}.`,
        txUrl: getBaseScanTxUrl(hash),
      });
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Klaim / Setor SPT Gagal',
        detail: error instanceof Error ? error.message : 'Transaksi settleTax gagal dieksekusi.',
      });
    }
  }

  return (
    <div className="space-y-6">
      {/* Banner Notifikasi Aksi Treasury Real-Time */}
      {actionNotice && (
        <div
          className={`flex items-start justify-between gap-4 rounded-2xl border p-4 text-sm shadow-lg ${
            actionNotice.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-100'
              : 'border-rose-500/40 bg-rose-950/40 text-rose-100'
          }`}
        >
          <div className="flex items-start gap-3">
            {actionNotice.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            )}
            <div>
              <p className="font-semibold">{actionNotice.title}</p>
              <p className="mt-0.5 text-xs opacity-90">{actionNotice.detail}</p>
              {(actionNotice.txUrl || actionNotice.secondaryTxUrl) && (
                <div className="mt-2 flex flex-wrap gap-3 text-xs">
                  {actionNotice.txUrl && (
                    <a
                      href={actionNotice.txUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-emerald-300 underline-offset-2 hover:underline"
                    >
                      Lihat Transaksi di BaseScan Sepolia
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                  {actionNotice.secondaryTxUrl && (
                    <a
                      href={actionNotice.secondaryTxUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-slate-300 underline-offset-2 hover:text-white hover:underline"
                    >
                      Lihat Tx EIP-2612 Permit
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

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
            onClick={refreshAllOnChainData}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching || isLoadingLogs ? 'animate-spin' : ''}`} />
            Sinkronkan RPC
          </button>
        </div>
      </div>

      {/* 3 Kartu Brankas Keuangan UMKM (Interaktif) */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {/* KARTU 1: Saldo Operasional (20%) */}
        <div className="flex flex-col justify-between rounded-2xl border border-sky-500/30 bg-slate-900/90 p-6 shadow-xl">
          <div>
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
              Tersedia langsung di dompet EOA{' '}
              <span className="font-mono text-slate-300">{shortenAddress(merchantAddress)}</span> untuk
              belanja bahan baku & bayar supplier tanpa ETH gas.
            </p>
          </div>

          <div className="mt-5 border-t border-slate-800/80 pt-4">
            <button
              type="button"
              disabled={operationalWei === 0n}
              onClick={() => setShowOperationalModal(true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500/20 px-4 py-2.5 text-xs font-semibold text-sky-200 ring-1 ring-inset ring-sky-500/40 transition hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              Kirim Operasional (Gasless)
            </button>
          </div>
        </div>

        {/* KARTU 2: Tabungan Berbunga (79,5%) */}
        <div className="flex flex-col justify-between rounded-2xl border border-emerald-500/30 bg-slate-900/90 p-6 shadow-xl">
          <div>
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
                <span className="font-mono font-semibold text-emerald-200">
                  +{formatWeiToIDR(realizedYieldWei)}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Total Distribusi Yield Vault</span>
                <span className="font-mono">{formatWeiToIDR(protocolTotalYieldWei)}</span>
              </div>
            </div>
          </div>

          <div className="mt-5 space-y-2 border-t border-slate-800/80 pt-4">
            <button
              type="button"
              disabled={isSimulatingYield || savingsShares === 0n}
              onClick={handleSimulateYield}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isSimulatingYield ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Menyuntikkan Yield On-Chain...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Simulasikan Distribusi Yield (+Rp 5.000)
                </>
              )}
            </button>

            <button
              type="button"
              disabled={savingsShares === 0n}
              onClick={() => setShowSavingsModal(true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-slate-950/70 px-4 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-950/50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              Tarik Tabungan ({Number(formatUnits(savingsShares, 21)).toLocaleString('id-ID', { maximumFractionDigits: 2 })} sIDRX)
            </button>
          </div>
        </div>

        {/* KARTU 3: Escrow Pajak PPh 0,5% */}
        <div className="flex flex-col justify-between rounded-2xl border border-amber-500/30 bg-slate-900/90 p-6 shadow-xl">
          <div>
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
                <span className="text-slate-400">Siklus Masa Pajak Aktif</span>
                <span className="font-mono font-semibold text-amber-200">
                  {hasActiveTaxCycle ? `Siklus #${nextUnsettledCycleId.toString()}` : 'Belum Ada'}
                </span>
              </div>
              {hasActiveTaxCycle && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Nominal Siklus Terkunci</span>
                  <span className="font-mono text-slate-200">{formatWeiToIDR(activeCycleAmountWei)}</span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1 text-slate-400">
                  <Clock className="h-3.5 w-3.5 text-amber-400" />
                  Countdown SPT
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
                  Buka Kunci (`unlockTimestamp`)
                </span>
                <span className="font-mono text-slate-200">{taxCountdown.unlockDateFormatted}</span>
              </div>
              {taxClaimableWei > 0n && (
                <div className="flex items-center justify-between text-emerald-300">
                  <span>Siap Setor SPT Sekarang</span>
                  <span className="font-mono font-semibold">{formatWeiToIDR(taxClaimableWei)}</span>
                </div>
              )}
            </div>
          </div>

          <div className="mt-5 border-t border-slate-800/80 pt-4">
            <div className="group relative">
              <button
                type="button"
                disabled={!canSettleTaxNow || isWalletSigning || isWalletTxConfirming}
                onClick={handleSettleTaxCycle}
                title={
                  canSettleTaxNow
                    ? 'Cairkan dana siklus masa pajak yang telah jatuh tempo untuk pelaporan SPT'
                    : 'Dana pajak dikunci 30 hari kalender sesuai PPh Final UMKM 0,5% (PP 55/2022) hingga jatuh tempo pelaporan SPT.'
                }
                className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                  canSettleTaxNow
                    ? 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                    : 'cursor-not-allowed border border-amber-500/25 bg-slate-950/70 text-amber-200/60'
                }`}
              >
                {isWalletSigning || isWalletTxConfirming ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Memproses Settlement SPT...
                  </>
                ) : canSettleTaxNow ? (
                  <>
                    <Landmark className="h-3.5 w-3.5" />
                    Setor / Klaim SPT (Siklus #{nextUnsettledCycleId.toString()})
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" />
                    Setor / Klaim SPT (Terkunci 30 Hari)
                  </>
                )}
              </button>

              {!canSettleTaxNow && (
                <div className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-400">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400/80" />
                  <span>
                    Time-lock 30 hari menjaga cadangan PPh Final UMKM 0,5% (PP 55/2022) agar tidak
                    terpakai sebelum jatuh tempo SPT ke{' '}
                    <span className="font-mono text-slate-300">{shortenAddress(taxSettlementRecipient)}</span>.
                  </span>
                </div>
              )}
            </div>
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

      {/* ================================================================= */}
      {/* MODAL 1: KIRIM DANA OPERASIONAL (GASLESS VIA EIP-2612 + RELAYER)  */}
      {/* ================================================================= */}
      {showOperationalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-base font-semibold text-white">Kirim Dana Operasional (Gasless)</h3>
                <p className="text-xs text-slate-400">
                  Belanjakan porsi 20% cair tanpa ETH gas (EIP-2612 Permit + Relayer Sponsor).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOperationalModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="flex items-center justify-between rounded-xl border border-sky-500/20 bg-sky-950/30 px-3.5 py-2.5 text-xs">
                <span className="text-slate-300">Saldo Operasional Tersedia</span>
                <span className="font-mono font-bold text-sky-300">{formatWeiToIDR(operationalWei)}</span>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-300">Alamat Penerima (Supplier / Off-Ramp)</label>
                  <button
                    type="button"
                    onClick={() => setOpRecipient(SAMPLE_SUPPLIER_ADDRESS)}
                    className="text-[11px] font-medium text-sky-400 hover:underline"
                  >
                    Isi Contoh Supplier
                  </button>
                </div>
                <input
                  type="text"
                  value={opRecipient}
                  onChange={(e) => setOpRecipient(e.target.value)}
                  placeholder="0x..."
                  disabled={isSendingOperational}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-white outline-none focus:border-sky-500"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Nominal Pengiriman (IDR)</label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                    Rp
                  </span>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={opAmountInput}
                    onChange={(e) => setOpAmountInput(e.target.value)}
                    placeholder="10000"
                    disabled={isSendingOperational}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pl-10 pr-3.5 font-mono text-sm font-semibold text-white outline-none focus:border-sky-500"
                  />
                </div>
                <div className="mt-2 flex gap-2">
                  {[0.25, 0.5, 1].map((pct) => {
                    const maxNum = Number(formatUnits(operationalWei, 18));
                    const val = Math.floor(maxNum * pct);
                    return (
                      <button
                        key={pct}
                        type="button"
                        disabled={isSendingOperational || maxNum <= 0}
                        onClick={() => setOpAmountInput(String(val > 0 ? val : maxNum))}
                        className="flex-1 rounded-lg border border-slate-700 bg-slate-800 py-1 text-xs font-medium text-slate-300 hover:border-sky-500 hover:text-white"
                      >
                        {pct === 1 ? 'Maks (100%)' : `${pct * 100}%`}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                disabled={isSendingOperational}
                onClick={handleSubmitOperationalTransfer}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSendingOperational ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Mengirim via Relayer Gasless...
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" />
                    Konfirmasi Kirim Operasional (Rp 0 Gas)
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL 2: TARIK TABUNGAN BERBUNGA (ERC-4626 WITHDRAW / REDEEM)     */}
      {/* ================================================================= */}
      {showSavingsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-base font-semibold text-white">Tarik Tabungan ERC-4626 (`sIDRX`)</h3>
                <p className="text-xs text-slate-400">
                  Cairkan pokok tabungan 79,5% beserta seluruh imbal hasil yield on-chain.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSavingsModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="space-y-1.5 rounded-xl border border-emerald-500/20 bg-emerald-950/30 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Kepemilikan Shares Vault (`sIDRX`)</span>
                  <span className="font-mono font-semibold text-emerald-200">
                    {Number(formatUnits(savingsShares, 21)).toLocaleString('id-ID', {
                      maximumFractionDigits: 4,
                    })}{' '}
                    sIDRX
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Nilai Aset Cair (`convertToAssets`)</span>
                  <span className="font-mono font-bold text-white">{formatWeiToIDR(savingsAssetsWei)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Yield Terealisasi dalam Shares</span>
                  <span className="font-mono text-emerald-300">+{formatWeiToIDR(realizedYieldWei)}</span>
                </div>
              </div>

              {/* Pilihan Mode Withdraw vs Redeem */}
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => setSavingsWithdrawMode('redeem')}
                  className={`rounded-lg py-2 text-xs font-semibold transition ${
                    savingsWithdrawMode === 'redeem'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Redeem 100% Shares
                </button>
                <button
                  type="button"
                  onClick={() => setSavingsWithdrawMode('withdraw')}
                  className={`rounded-lg py-2 text-xs font-semibold transition ${
                    savingsWithdrawMode === 'withdraw'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Withdraw Nominal IDR
                </button>
              </div>

              {savingsWithdrawMode === 'withdraw' && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Nominal Penarikan Tabungan (IDR)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                      Rp
                    </span>
                    <input
                      type="number"
                      min="1"
                      step="any"
                      value={savingsWithdrawInput}
                      onChange={(e) => setSavingsWithdrawInput(e.target.value)}
                      placeholder="50000"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pl-10 pr-3.5 font-mono text-sm font-semibold text-white outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              )}

              {!isConnectedAsMerchant ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/30 p-3.5 text-xs text-amber-200">
                  <p className="font-semibold">Akses Non-Kustodial Pemilik EOA</p>
                  <p className="mt-1 text-amber-200/80">
                    Relayer tidak diizinkan menyentuh shares `sIDRX` merchant. Hubungkan dompet{' '}
                    <span className="font-mono text-white">{shortenAddress(merchantAddress, 6)}</span> pada
                    header untuk menandatangani fungsi ERC-4626{' '}
                    <code className="font-mono">{savingsWithdrawMode}()</code> langsung di Base Sepolia.
                  </p>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isWalletSigning || isWalletTxConfirming}
                  onClick={handleWalletSavingsWithdraw}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isWalletSigning || isWalletTxConfirming ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Menunggu Konfirmasi Base Sepolia...
                    </>
                  ) : (
                    <>
                      <ArrowDownToLine className="h-4 w-4" />
                      {savingsWithdrawMode === 'redeem'
                        ? `Redeem Semua (${formatWeiToIDR(savingsAssetsWei)})`
                        : 'Eksekusi Withdraw ERC-4626'}
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
