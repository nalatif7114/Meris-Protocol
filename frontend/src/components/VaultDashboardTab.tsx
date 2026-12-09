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
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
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
import { formatCountdown, formatIDR, formatUSDC, formatWeiToIDR, shortenAddress } from '../utils/format';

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
  const [copiedDelegation, setCopiedDelegation] = useState(false);

  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);
  const [isSimulatingYield, setIsSimulatingYield] = useState(false);

  // Modal 1: Kirim Dana Operasional (Gasless)
  const [showOperationalModal, setShowOperationalModal] = useState(false);
  const [opRecipient, setOpRecipient] = useState<string>('');
  const [opAmountInput, setOpAmountInput] = useState<string>('');
  const [isSendingOperational, setIsSendingOperational] = useState(false);

  // Modal 2: Tarik Tabungan ERC-4626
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

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const { data: merchantCode, refetch: refetchCode } = useBytecode({
    address: merchantAddress,
    chainId: baseSepolia.id,
    query: { enabled: contractsReady },
  });

  const expectedDelegationCode = `0xef0100${ENV.contracts.merchantAccount7702.slice(2).toLowerCase()}`;
  const isDelegated7702 = Boolean(
    merchantCode && merchantCode.toLowerCase().startsWith(expectedDelegationCode)
  );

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

  useEffect(() => {
    if (refreshTrigger > 0 || isWalletTxConfirmed) {
      refreshAllOnChainData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTrigger, isWalletTxConfirmed]);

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
          timestamp: `Blok #${log.blockNumber.toString()}`,
        }));

      setOnChainLogs(mapped);
    } catch {
      // Tetap tampilkan riwayat dari Relayer API apabila RPC membatasi getLogs
    } finally {
      setIsLoadingLogs(false);
    }
  }

  useEffect(() => {
    void fetchOnChainSplitLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchantAddress, contractsReady]);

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

  const operationalNum = Number(formatUnits(operationalWei, 18));
  const savingsNumeric = Number(formatUnits(savingsAssetsWei, 18));
  const taxNum = Number(formatUnits(taxLockedWei, 18));
  const totalPortfolioWei = operationalWei + savingsAssetsWei + taxLockedWei;
  const totalPortfolioNum = operationalNum + savingsNumeric + taxNum;

  const portfolioPct = useMemo(() => {
    if (totalPortfolioNum <= 0) {
      return { op: 0, savings: 0, tax: 0 };
    }
    return {
      op: (operationalNum / totalPortfolioNum) * 100,
      savings: (savingsNumeric / totalPortfolioNum) * 100,
      tax: (taxNum / totalPortfolioNum) * 100,
    };
  }, [operationalNum, savingsNumeric, taxNum, totalPortfolioNum]);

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

  const opValidation = useMemo(() => {
    const recipient = opRecipient.trim();
    const amountNum = Number(opAmountInput.replace(/[^0-9.]/g, ''));
    const recipientError =
      recipient.length > 0 && !isAddress(recipient)
        ? 'Tulis alamat Ethereum valid yang diawali 0x.'
        : null;
    const amountError =
      opAmountInput.length > 0 && (!Number.isFinite(amountNum) || amountNum <= 0)
        ? 'Tulis nominal pengiriman lebih dari Rp 0.'
        : amountNum > operationalNum
          ? `Nominal melebihi saldo cair (${formatWeiToIDR(operationalWei)}).`
          : null;
    const isValid =
      isAddress(recipient) &&
      Number.isFinite(amountNum) &&
      amountNum > 0 &&
      amountNum <= operationalNum;
    return { recipient, amountNum, recipientError, amountError, isValid };
  }, [opRecipient, opAmountInput, operationalNum, operationalWei]);

  const savingsValidation = useMemo(() => {
    if (savingsWithdrawMode === 'redeem') {
      return { error: null, isValid: savingsShares > 0n };
    }
    const cleaned = savingsWithdrawInput.replace(/[^0-9.]/g, '');
    const amountNum = Number(cleaned);
    if (savingsWithdrawInput.length === 0) {
      return { error: null, isValid: false };
    }
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      return { error: 'Tulis nominal penarikan lebih dari Rp 0.', isValid: false };
    }
    if (amountNum > savingsNumeric) {
      return {
        error: `Nominal melebihi saldo tabungan (${formatWeiToIDR(savingsAssetsWei)}).`,
        isValid: false,
      };
    }
    return { error: null, isValid: true };
  }, [savingsWithdrawMode, savingsWithdrawInput, savingsShares, savingsNumeric, savingsAssetsWei]);

  async function handleCopyDelegation() {
    const valueToCopy =
      isDelegated7702 && merchantCode ? merchantCode : ENV.contracts.merchantAccount7702;
    try {
      await navigator.clipboard.writeText(valueToCopy);
      setCopiedDelegation(true);
      setTimeout(() => setCopiedDelegation(false), 1600);
    } catch {
      // Clipboard API unavailable
    }
  }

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
        throw new Error(payload.error || 'Gagal menyimulasikan distribusi bunga vault.');
      }

      setActionNotice({
        type: 'success',
        title: `Distribusi bunga +${formatIDR(payload.data.yieldAmountIDR, false)} berhasil`,
        detail: `Total aset brankas naik dari ${formatIDR(payload.data.totalAssetsBeforeIDR)} menjadi ${formatIDR(payload.data.totalAssetsAfterIDR)}.`,
        txUrl: payload.data.explorerUrl,
      });

      refreshAllOnChainData();
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Distribusi bunga gagal',
        detail: error instanceof Error ? error.message : 'Tidak dapat menghubungi Backend Relayer.',
      });
    } finally {
      setIsSimulatingYield(false);
    }
  }

  async function handleSubmitOperationalTransfer() {
    if (!opValidation.isValid) return;

    setIsSendingOperational(true);
    setActionNotice(null);

    try {
      const response = await fetch(`${ENV.relayerApiUrl}/api/merchant/withdraw-operational`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantAddress,
          toAddress: opValidation.recipient,
          amountIDR: opValidation.amountNum,
        }),
      });

      const payload = (await response.json()) as WithdrawOperationalResponse;
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal mengirim dana operasional.');
      }

      setActionNotice({
        type: 'success',
        title: `Kas operasional ${formatIDR(payload.data.amountIDR)} terkirim`,
        detail: `Penerima ${shortenAddress(payload.data.toAddress, 6)} · Sisa kas cair: ${formatIDR(payload.data.remainingOperationalIDR)}.`,
        txUrl: payload.data.explorerUrl,
        secondaryTxUrl: payload.data.permitExplorerUrl,
      });

      setShowOperationalModal(false);
      setOpAmountInput('');
      refreshAllOnChainData();
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Pengiriman kas operasional gagal',
        detail: error instanceof Error ? error.message : 'Terjadi kesalahan saat eksekusi Relayer.',
      });
    } finally {
      setIsSendingOperational(false);
    }
  }

  async function handleWalletSavingsWithdraw() {
    if (!isConnectedAsMerchant || !savingsValidation.isValid) return;

    setActionNotice(null);
    try {
      let hash: `0x${string}`;
      if (savingsWithdrawMode === 'redeem') {
        hash = await writeContractAsync({
          address: ENV.contracts.idrxSavingsVault,
          abi: IDRX_SAVINGS_VAULT_ABI,
          functionName: 'redeem',
          args: [savingsShares, merchantAddress, merchantAddress],
          chainId: baseSepolia.id,
        });
      } else {
        const cleaned = savingsWithdrawInput.replace(/[^0-9.]/g, '');
        const assetsWei = parseUnits(cleaned, 18);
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
        title: 'Penarikan tabungan sIDRX dikirim',
        detail: 'Menunggu konfirmasi blok Base Sepolia. Dana IDRX cair masuk ke EOA Anda.',
        txUrl: getBaseScanTxUrl(hash),
      });
      setShowSavingsModal(false);
      setSavingsWithdrawInput('');
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Penarikan tabungan dibatalkan atau gagal',
        detail: error instanceof Error ? error.message : 'Transaksi ditolak oleh dompet.',
      });
    }
  }

  function handleExportTaxCsv() {
    const escapeCsv = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const downloadTimestamp = new Date().toLocaleString('id-ID', {
      dateStyle: 'medium',
      timeStyle: 'medium',
    });
    const totalManagedVolumeWei =
      accountingStats && accountingStats[0] > 0n ? accountingStats[0] : totalPortfolioWei;
    const totalManagedVolumeIDRX = Number(formatUnits(totalManagedVolumeWei, 18)).toFixed(2);
    const lockedTaxIDRX = Number(formatUnits(taxLockedWei, 18)).toFixed(2);
    const realizedYieldIDRX = Number(formatUnits(realizedYieldWei, 18)).toFixed(2);
    const estimatedYieldSummary = `${realizedYieldIDRX} IDRX terkumpul (+${estimatedDailyYieldIDR.toFixed(2)} IDRX/hari @ ${ENV.estimatedApyPercent}% APY)`;
    const lockStatus = !hasActiveTaxCycle
      ? 'Belum ada siklus pajak aktif'
      : taxCountdown.isUnlocked
        ? `Terbuka (Siap dicairkan - Siklus #${nextUnsettledCycleId.toString()})`
        : `Terkunci 30 Hari (${taxCountdown.label}, buka: ${taxCountdown.unlockDateFormatted})`;

    const rows: [string, string][] = [
      ['Keterangan', 'Nilai'],
      ['Tanggal & Waktu Unduh', downloadTimestamp],
      ['Alamat EOA Merchant Aktif', merchantAddress],
      ['Total Volume Omzet QRIS Terkelola (IDRX)', totalManagedVolumeIDRX],
      ['Saldo Escrow Pajak PPh Final 0,5% Terkunci (IDRX)', lockedTaxIDRX],
      ['Estimasi Imbal Hasil Tabungan sIDRX (IDRX)', estimatedYieldSummary],
      [
        'Status Kunci 30 Hari & Jaringan (Base Sepolia 84532)',
        `${lockStatus} | Base Sepolia (${baseSepolia.id})`,
      ],
    ];

    const csvContent = `\uFEFF${rows.map(([k, v]) => `${escapeCsv(k)},${escapeCsv(v)}`).join('\r\n')}\r\n`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'laporan-pph-final-kora.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  async function handleSettleTaxCycle() {
    if (!canSettleTaxNow) return;
    if (!canWalletSettleTax) {
      setActionNotice({
        type: 'error',
        title: 'Otorisasi dompet pemilik diperlukan',
        detail: `Hubungkan dompet merchant (${shortenAddress(merchantAddress, 6)}) atau penerima SPT (${shortenAddress(taxSettlementRecipient, 6)}) untuk mencairkan siklus #${nextUnsettledCycleId.toString()}.`,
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
        title: `Pencairan SPT siklus #${nextUnsettledCycleId.toString()} dikirim`,
        detail: `Dana pajak disalurkan ke ${shortenAddress(taxSettlementRecipient, 6)}.`,
        txUrl: getBaseScanTxUrl(hash),
      });
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Pencairan SPT gagal',
        detail: error instanceof Error ? error.message : 'Transaksi settleTax gagal dieksekusi.',
      });
    }
  }

  return (
    <div className="space-y-12">
      {/* Status Notification Strip */}
      {actionNotice && (
        <div
          role="status"
          className="kora-panel flex items-start justify-between gap-4 p-5"
        >
          <div className="flex items-start gap-3">
            {actionNotice.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--action)]" />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            )}
            <div>
              <p className="text-[16px] font-medium text-[var(--ink)]">{actionNotice.title}</p>
              <p className="mt-1 text-[15px] text-[var(--c-text)]">{actionNotice.detail}</p>
              {(actionNotice.txUrl || actionNotice.secondaryTxUrl) && (
                <div className="mt-3 flex flex-wrap gap-5">
                  {actionNotice.txUrl && (
                    <a
                      href={actionNotice.txUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="kora-link"
                    >
                      <span>Lihat di BaseScan</span>
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  )}
                  {actionNotice.secondaryTxUrl && (
                    <a
                      href={actionNotice.secondaryTxUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="kora-link text-[var(--muted)]"
                    >
                      <span>Lihat transaksi EIP-2612 Permit</span>
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            aria-label="Tutup pemberitahuan"
            onClick={() => setActionNotice(null)}
            className="kora-btn kora-btn--secondary !min-h-[38px] !px-0 w-[38px]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* OPEN TOP PORTFOLIO HEADER (Directly on Ground · Zero Box Clutter)   */}
      {/* =================================================================== */}
      <section aria-label="Ringkasan total aset merchant" className="border-b border-[var(--line)] pb-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="t-label">Total aset terkelola di Base Sepolia</p>
            <h1 className="t-h2 mt-2 font-mono tabular-nums">
              {formatWeiToIDR(totalPortfolioWei)}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleCopyDelegation()}
              title="Salin kode delegasi EIP-7702"
              className="kora-btn kora-btn--secondary !px-3.5 font-mono text-[13px] tabular-nums"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isDelegated7702 ? 'bg-[var(--action)]' : 'bg-[#E5A024]'
                }`}
              />
              <span>
                {copiedDelegation
                  ? 'Kode disalin'
                  : isDelegated7702
                    ? `0xef0100${ENV.contracts.merchantAccount7702.slice(2, 6)}...${ENV.contracts.merchantAccount7702.slice(-4)}`
                    : 'EIP-7702 belum aktif'}
              </span>
              {copiedDelegation ? (
                <Check className="h-3.5 w-3.5 text-[var(--action)]" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-[var(--muted)]" />
              )}
            </button>

            <button
              type="button"
              onClick={refreshAllOnChainData}
              className="kora-btn kora-btn--secondary !px-4 text-[14px]"
            >
              <RefreshCw
                className={`h-4 w-4 ${isFetching || isLoadingLogs ? 'animate-spin' : ''}`}
              />
              <span>Segarkan data</span>
            </button>
          </div>
        </div>

        {/* Segmented Composition Bar */}
        <div className="mt-6">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--g-alt)]">
            {totalPortfolioNum > 0 && (
              <>
                <div
                  style={{ width: `${portfolioPct.op}%` }}
                  className="h-full bg-[var(--ink)] transition-all duration-300"
                />
                <div
                  style={{ width: `${portfolioPct.savings}%` }}
                  className="h-full border-l border-[var(--g-main)] bg-[var(--action)] transition-all duration-300"
                />
                <div
                  style={{ width: `${Math.max(portfolioPct.tax, taxNum > 0 ? 1 : 0)}%` }}
                  className="h-full border-l border-[var(--g-main)] bg-[#E5A024] transition-all duration-300"
                />
              </>
            )}
          </div>

          <div className="mt-3.5 flex flex-wrap items-center gap-x-8 gap-y-2 text-[15px] text-[var(--c-text)]">
            <span className="inline-flex items-center gap-2 font-mono tabular-nums">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[var(--ink)]" />
              <span className="font-sans">Kas operasional</span> {portfolioPct.op.toFixed(1)}%
            </span>
            <span className="inline-flex items-center gap-2 font-mono tabular-nums">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[var(--action)]" />
              <span className="font-sans">Tabungan sIDRX</span> {portfolioPct.savings.toFixed(1)}%
            </span>
            <span className="inline-flex items-center gap-2 font-mono tabular-nums">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[#E5A024]" />
              <span className="font-sans">Cadangan pajak</span> {portfolioPct.tax.toFixed(2)}%
            </span>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 3 EQUAL-HEIGHT TREASURY CARDS (1 Box Deep · Ruled Rows Inside)      */}
      {/* =================================================================== */}
      <section aria-label="Tiga brankas merchant" className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Card 1: Kas Operasional (20%) */}
        <article className="kora-panel flex flex-col justify-between p-6 sm:p-7">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="t-card-title">Kas operasional cair</h2>
              <span className="font-mono text-[13px] tabular-nums text-[var(--muted)]">20,0%</span>
            </div>

            <p className="t-stat mt-4 font-mono text-[var(--ink)]">
              {formatWeiToIDR(operationalWei)}
            </p>

            <dl className="kora-rows mt-6 border-t border-[var(--line)]">
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Akun EOA</dt>
                <dd className="font-mono text-[14px] tabular-nums text-[var(--c-text)]">
                  {shortenAddress(merchantAddress, 5)}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Metode kirim</dt>
                <dd className="text-[15px] text-[var(--c-text)]">EIP-2612 tanpa gas</dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Ketersediaan</dt>
                <dd className="text-[15px] font-medium text-[var(--action)]">Cair setiap saat</dd>
              </div>
            </dl>
          </div>

          <div className="mt-6 pt-2">
            <button
              type="button"
              disabled={operationalWei === 0n}
              onClick={() => setShowOperationalModal(true)}
              className="kora-btn kora-btn--secondary w-full"
            >
              Kirim dana operasional
            </button>
          </div>
        </article>

        {/* Card 2: Tabungan Berbunga sIDRX (79.5%) */}
        <article className="kora-panel flex flex-col justify-between p-6 sm:p-7">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="t-card-title">Tabungan sIDRX</h2>
              <span className="font-mono text-[13px] tabular-nums text-[var(--action)]">
                79,5% · ERC-4626
              </span>
            </div>

            <p className="t-stat mt-4 font-mono text-[var(--ink)]">
              {formatWeiToIDR(savingsAssetsWei)}
            </p>

            <dl className="kora-rows mt-6 border-t border-[var(--line)]">
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">
                  Estimasi bunga ({ENV.estimatedApyPercent}%/thn)
                </dt>
                <dd className="font-mono text-[14px] tabular-nums text-[var(--action)]">
                  +{formatIDR(estimatedDailyYieldIDR)}/hari
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Bunga terkumpul</dt>
                <dd className="font-mono text-[14px] font-medium tabular-nums text-[var(--action)]">
                  +{formatWeiToIDR(realizedYieldWei)}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Total bunga protokol</dt>
                <dd className="font-mono text-[14px] tabular-nums text-[var(--c-text)]">
                  {formatWeiToIDR(protocolTotalYieldWei)}
                </dd>
              </div>
            </dl>
          </div>

          <div className="mt-6 space-y-2.5 pt-2">
            <button
              type="button"
              disabled={isSimulatingYield || savingsShares === 0n}
              onClick={() => void handleSimulateYield()}
              className="kora-btn kora-btn--primary w-full"
            >
              {isSimulatingYield ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Mendistribusikan bunga...</span>
                </>
              ) : (
                <span>Distribusikan bunga +Rp 5.000</span>
              )}
            </button>

            <button
              type="button"
              disabled={savingsShares === 0n}
              onClick={() => setShowSavingsModal(true)}
              className="kora-btn kora-btn--secondary w-full text-[14px]"
            >
              Tarik tabungan (
              {Number(formatUnits(savingsShares, 21)).toLocaleString('id-ID', {
                maximumFractionDigits: 2,
              })}{' '}
              sIDRX)
            </button>
          </div>
        </article>

        {/* Card 3: Cadangan Pajak PPh 0.5% */}
        <article className="kora-panel flex flex-col justify-between p-6 sm:p-7">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="t-card-title">Cadangan pajak PPh</h2>
                <span className="font-mono text-[13px] tabular-nums text-[#E5A024]">
                  0,5% · PP 55/2022
                </span>
              </div>
              <button
                type="button"
                onClick={handleExportTaxCsv}
                className="kora-btn kora-btn--secondary !min-h-[34px] !px-3 text-[12px]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export Laporan Pajak (CSV)</span>
              </button>
            </div>

            <p className="t-stat mt-4 font-mono text-[var(--ink)]">
              {formatWeiToIDR(taxLockedWei)}
            </p>

            <dl className="kora-rows mt-6 border-t border-[var(--line)]">
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Siklus masa pajak</dt>
                <dd className="font-mono text-[14px] tabular-nums text-[var(--c-text)]">
                  {hasActiveTaxCycle
                    ? `#${nextUnsettledCycleId.toString()} · ${formatWeiToIDR(activeCycleAmountWei)}`
                    : 'Belum ada'}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Status kunci SPT</dt>
                <dd
                  className={`font-mono text-[14px] font-medium tabular-nums ${
                    taxCountdown.isUnlocked ? 'text-[var(--action)]' : 'text-[#E5A024]'
                  }`}
                >
                  {taxCountdown.label}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-[15px] text-[var(--muted)]">Jadwal buka kunci</dt>
                <dd className="font-mono text-[14px] tabular-nums text-[var(--c-text)]">
                  {taxCountdown.unlockDateFormatted}
                </dd>
              </div>
            </dl>
          </div>

          <div className="mt-6 pt-2">
            <button
              type="button"
              disabled={!canSettleTaxNow || isWalletSigning || isWalletTxConfirming}
              onClick={() => void handleSettleTaxCycle()}
              className={`kora-btn w-full ${
                canSettleTaxNow ? 'kora-btn--ink' : 'kora-btn--secondary'
              }`}
            >
              {isWalletSigning || isWalletTxConfirming ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Memproses pencairan SPT...</span>
                </>
              ) : canSettleTaxNow ? (
                <span>Cairkan dana SPT siklus #{nextUnsettledCycleId.toString()}</span>
              ) : (
                <>
                  <Lock className="h-4 w-4 text-[#E5A024]" />
                  <span>Terkunci 30 hari hingga SPT</span>
                </>
              )}
            </button>
          </div>
        </article>
      </section>

      {/* =================================================================== */}
      {/* OPEN FINANCIAL AUDIT LEDGER (Directly on Ground · No Outer Box)     */}
      {/* =================================================================== */}
      <section aria-label="Buku besar transaksi on-chain" className="border-t border-[var(--line)] pt-8">
        <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="t-h3">Buku besar pembagian otomatis</h2>
            <p className="mt-1 text-[15px] text-[var(--muted)]">
              Catatan transaksi langsung dari Relayer dan event kontrak Base Sepolia.
            </p>
          </div>
          <span className="font-mono text-[14px] tabular-nums text-[var(--muted)]">
            {mergedTransactions.length} entri
          </span>
        </div>

        {mergedTransactions.length === 0 ? (
          <p className="border-y border-[var(--line)] py-10 text-[16px] text-[var(--muted)]">
            Belum ada transaksi tercatat pada akun EOA ini. Jalankan simulasi pembayaran di tab
            Kasir QRIS.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--line)] text-[13px] font-medium text-[var(--muted)]">
                  <th className="pb-3.5 font-medium">Waktu atau blok</th>
                  <th className="pb-3.5 text-right font-medium">Tagihan bruto</th>
                  <th className="pb-3.5 text-right font-medium">Kas cair (20%)</th>
                  <th className="pb-3.5 text-right font-medium">Tabungan sIDRX (79,5%)</th>
                  <th className="pb-3.5 text-right font-medium">Pajak PPh (0,5%)</th>
                  <th className="pb-3.5 pl-6 font-medium">Jalur</th>
                  <th className="pb-3.5 text-right font-medium">Bukti blok</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {mergedTransactions.map((tx) => (
                  <tr key={tx.splitTxHash}>
                    <td className="py-4 font-mono text-[14px] tabular-nums text-[var(--muted)]">
                      {tx.timestamp.startsWith('Blok') || tx.timestamp.startsWith('Block')
                        ? tx.timestamp
                        : new Date(tx.timestamp).toLocaleTimeString('id-ID')}
                    </td>
                    <td className="py-4 text-right font-mono font-medium tabular-nums text-[var(--ink)]">
                      <div>{formatIDR(tx.breakdown.grossIDR)}</div>
                      {tx.crossCurrency && (
                        <div className="text-[12px] font-normal text-[var(--muted)]">
                          dari {formatUSDC(tx.crossCurrency.amountUSDC)}
                        </div>
                      )}
                    </td>
                    <td className="py-4 text-right font-mono tabular-nums text-[var(--c-text)]">
                      {formatIDR(tx.breakdown.operationalIDR)}
                    </td>
                    <td className="py-4 text-right font-mono tabular-nums text-[var(--action)]">
                      {formatIDR(tx.breakdown.savingsYieldIDR)}
                    </td>
                    <td className="py-4 text-right font-mono tabular-nums text-[#E5A024]">
                      {formatIDR(tx.breakdown.taxPPhIDR)}
                    </td>
                    <td className="py-4 pl-6 text-[14px] text-[var(--c-text)]">
                      {tx.paymentCurrency === 'USDC'
                        ? 'USDC Swap'
                        : tx.txType === 'eip7702'
                          ? 'EIP-7702'
                          : 'On-chain'}
                    </td>
                    <td className="py-4 text-right">
                      <a
                        href={tx.explorerUrls.splitTx}
                        target="_blank"
                        rel="noreferrer"
                        className="kora-link font-mono text-[13px] tabular-nums"
                      >
                        <span>{shortenAddress(tx.splitTxHash, 5)}</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* MODAL 1: KIRIM DANA OPERASIONAL (EIP-2612 GASLESS PERMIT)           */}
      {/* =================================================================== */}
      {showOperationalModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-op-title"
          onClick={() => !isSendingOperational && setShowOperationalModal(false)}
        >
          <div
            className="kora-panel w-full max-w-md p-6 sm:p-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-[var(--line)] pb-4">
              <div>
                <p className="t-label">EIP-2612 Permit · 0 ETH biaya gas</p>
                <h3 id="modal-op-title" className="t-card-title mt-1">
                  Kirim dana operasional
                </h3>
              </div>
              <button
                type="button"
                aria-label="Tutup jendela kirim dana"
                disabled={isSendingOperational}
                onClick={() => setShowOperationalModal(false)}
                className="kora-btn kora-btn--secondary !min-h-[38px] !px-0 w-[38px]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 space-y-5">
              <div className="flex items-center justify-between border-b border-[var(--line)] pb-3 text-[15px]">
                <span className="text-[var(--muted)]">Saldo kas tersedia</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink)]">
                  {formatWeiToIDR(operationalWei)}
                </span>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label htmlFor="op-recipient-input" className="kora-field-label !mb-0">
                    Alamat dompet penerima
                  </label>
                  <button
                    type="button"
                    onClick={() => setOpRecipient(SAMPLE_SUPPLIER_ADDRESS)}
                    className="text-[13px] font-medium text-[var(--action)] hover:underline"
                  >
                    Isi alamat contoh pemasok
                  </button>
                </div>
                <input
                  id="op-recipient-input"
                  type="text"
                  aria-invalid={Boolean(opValidation.recipientError)}
                  value={opRecipient}
                  onChange={(e) => setOpRecipient(e.target.value)}
                  placeholder="0x..."
                  disabled={isSendingOperational}
                  className="kora-input font-mono text-[14px] tabular-nums"
                />
                {opValidation.recipientError && (
                  <p className="mt-1.5 text-[13px] text-rose-400">{opValidation.recipientError}</p>
                )}
              </div>

              <div>
                <label htmlFor="op-amount-input" className="kora-field-label">
                  Nominal pengiriman (Rupiah)
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-mono text-[15px] text-[var(--muted)]">
                    Rp
                  </span>
                  <input
                    id="op-amount-input"
                    type="number"
                    min="1"
                    step="any"
                    aria-invalid={Boolean(opValidation.amountError)}
                    value={opAmountInput}
                    onChange={(e) => setOpAmountInput(e.target.value)}
                    placeholder="10000"
                    disabled={isSendingOperational}
                    className="kora-input !pl-11 font-mono tabular-nums"
                  />
                </div>
                {opValidation.amountError && (
                  <p className="mt-1.5 text-[13px] text-rose-400">{opValidation.amountError}</p>
                )}

                <div className="mt-2.5 grid grid-cols-3 gap-2">
                  {[0.25, 0.5, 1].map((pct) => {
                    const val = Math.floor(operationalNum * pct);
                    return (
                      <button
                        key={pct}
                        type="button"
                        disabled={isSendingOperational || operationalNum <= 0}
                        onClick={() => setOpAmountInput(String(val > 0 ? val : operationalNum))}
                        className="min-h-[40px] rounded-[var(--r-btn)] border border-[var(--line-strong)] font-mono text-[13px] tabular-nums text-[var(--c-text)] hover:border-[var(--ink)]"
                      >
                        {pct === 1 ? '100% saldo' : `${pct * 100}%`}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                disabled={isSendingOperational || !opValidation.isValid}
                onClick={() => void handleSubmitOperationalTransfer()}
                className="kora-btn kora-btn--ink w-full"
              >
                {isSendingOperational ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Mengirim melalui Relayer...</span>
                  </>
                ) : (
                  <span>Kirim dana operasional</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 2: TARIK TABUNGAN ERC-4626 sIDRX                              */}
      {/* =================================================================== */}
      {showSavingsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-savings-title"
          onClick={() => !isWalletSigning && setShowSavingsModal(false)}
        >
          <div
            className="kora-panel w-full max-w-md p-6 sm:p-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-[var(--line)] pb-4">
              <div>
                <p className="t-label">Brankas non-kustodial ERC-4626</p>
                <h3 id="modal-savings-title" className="t-card-title mt-1">
                  Tarik tabungan sIDRX
                </h3>
              </div>
              <button
                type="button"
                aria-label="Tutup jendela tarik tabungan"
                onClick={() => setShowSavingsModal(false)}
                className="kora-btn kora-btn--secondary !min-h-[38px] !px-0 w-[38px]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-5">
              <dl className="kora-rows">
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[15px] text-[var(--muted)]">Kepemilikan unit</dt>
                  <dd className="font-mono text-[14px] tabular-nums text-[var(--c-text)]">
                    {Number(formatUnits(savingsShares, 21)).toLocaleString('id-ID', {
                      maximumFractionDigits: 4,
                    })}{' '}
                    sIDRX
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[15px] text-[var(--muted)]">Nilai aset cair</dt>
                  <dd className="font-mono text-[15px] font-medium tabular-nums text-[var(--ink)]">
                    {formatWeiToIDR(savingsAssetsWei)}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[15px] text-[var(--muted)]">Bunga terkumpul</dt>
                  <dd className="font-mono text-[14px] tabular-nums text-[var(--action)]">
                    +{formatWeiToIDR(realizedYieldWei)}
                  </dd>
                </div>
              </dl>

              <div
                role="tablist"
                aria-label="Metode penarikan tabungan"
                className="grid grid-cols-2 gap-1 rounded-[var(--r-btn)] border border-[var(--line-strong)] bg-[var(--g-main)] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={savingsWithdrawMode === 'redeem'}
                  onClick={() => setSavingsWithdrawMode('redeem')}
                  className={`min-h-[40px] rounded-[6px] text-[14px] font-medium transition-colors ${
                    savingsWithdrawMode === 'redeem'
                      ? 'bg-[var(--ink)] text-[var(--g-main)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Cairkan 100% unit
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={savingsWithdrawMode === 'withdraw'}
                  onClick={() => setSavingsWithdrawMode('withdraw')}
                  className={`min-h-[40px] rounded-[6px] text-[14px] font-medium transition-colors ${
                    savingsWithdrawMode === 'withdraw'
                      ? 'bg-[var(--ink)] text-[var(--g-main)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Tarik nominal tertentu
                </button>
              </div>

              {savingsWithdrawMode === 'withdraw' && (
                <div>
                  <label htmlFor="savings-withdraw-input" className="kora-field-label">
                    Nominal penarikan (Rupiah)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-mono text-[15px] text-[var(--muted)]">
                      Rp
                    </span>
                    <input
                      id="savings-withdraw-input"
                      type="number"
                      min="1"
                      step="any"
                      aria-invalid={Boolean(savingsValidation.error)}
                      value={savingsWithdrawInput}
                      onChange={(e) => setSavingsWithdrawInput(e.target.value)}
                      placeholder="50000"
                      className="kora-input !pl-11 font-mono tabular-nums"
                    />
                  </div>
                  {savingsValidation.error && (
                    <p className="mt-1.5 text-[13px] text-rose-400">{savingsValidation.error}</p>
                  )}
                </div>
              )}

              {!isConnectedAsMerchant ? (
                <p className="border-t border-[var(--line)] pt-4 text-[14px] leading-[1.6] text-[var(--c-text)]">
                  Penarikan tabungan sIDRX hanya dapat dieksekusi oleh pemilik dompet{' '}
                  <span className="font-mono text-[var(--ink)]">
                    {shortenAddress(merchantAddress, 6)}
                  </span>
                  . Hubungkan dompet tersebut pada bilah navigasi atas untuk melanjutkan.
                </p>
              ) : (
                <button
                  type="button"
                  disabled={isWalletSigning || isWalletTxConfirming || !savingsValidation.isValid}
                  onClick={() => void handleWalletSavingsWithdraw()}
                  className="kora-btn kora-btn--primary w-full"
                >
                  {isWalletSigning || isWalletTxConfirming ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Menunggu konfirmasi Base Sepolia...</span>
                    </>
                  ) : (
                    <span>
                      {savingsWithdrawMode === 'redeem'
                        ? `Cairkan seluruh tabungan (${formatWeiToIDR(savingsAssetsWei)})`
                        : 'Tarik tabungan sIDRX'}
                    </span>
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
