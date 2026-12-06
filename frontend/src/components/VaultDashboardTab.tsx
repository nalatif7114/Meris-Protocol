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
  ExternalLink,
  Info,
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
  const [copiedDelegation, setCopiedDelegation] = useState(false);

  // Interactive Treasury Actions state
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

  // Detik countdown real-time untuk pembukaan kunci pajak 30 hari
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Cek designator bytecode delegasi EIP-7702 (`0xef0100...`)
  const { data: merchantCode, refetch: refetchCode } = useBytecode({
    address: merchantAddress,
    chainId: baseSepolia.id,
    query: { enabled: contractsReady },
  });

  const expectedDelegationCode = `0xef0100${ENV.contracts.merchantAccount7702.slice(2).toLowerCase()}`;
  const isDelegated7702 = Boolean(
    merchantCode && merchantCode.toLowerCase().startsWith(expectedDelegationCode)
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

  // Konversi ERC-4626 shares -> total aset IDRX riil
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

  // Detail siklus pajak aktif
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

  // Statistik pokok dari ERC-7201 storage di EOA merchant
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
          timestamp: `Block #${log.blockNumber.toString()}`,
        }));

      setOnChainLogs(mapped);
    } catch {
      // Tetap tampilkan log dari Relayer API jika RPC membatasi getLogs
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

  // Kalkulasi metrik finansial & komposisi portofolio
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

  // Instant inline validation for Modal 1 (Operational Transfer)
  const opValidation = useMemo(() => {
    const recipient = opRecipient.trim();
    const amountNum = Number(opAmountInput.replace(/[^0-9.]/g, ''));
    const recipientError =
      recipient.length > 0 && !isAddress(recipient) ? 'Format alamat EVM (0x...) tidak valid.' : null;
    const amountError =
      opAmountInput.length > 0 && (!Number.isFinite(amountNum) || amountNum <= 0)
        ? 'Nominal harus lebih besar dari Rp 0.'
        : amountNum > operationalNum
          ? `Melebihi saldo cair (${formatWeiToIDR(operationalWei)}).`
          : null;
    const isValid =
      isAddress(recipient) &&
      Number.isFinite(amountNum) &&
      amountNum > 0 &&
      amountNum <= operationalNum;
    return { recipient, amountNum, recipientError, amountError, isValid };
  }, [opRecipient, opAmountInput, operationalNum, operationalWei]);

  // Instant inline validation for Modal 2 (Savings Withdraw)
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
      return { error: 'Masukkan nominal penarikan > Rp 0.', isValid: false };
    }
    if (amountNum > savingsNumeric) {
      return { error: `Melebihi aset tabungan (${formatWeiToIDR(savingsAssetsWei)}).`, isValid: false };
    }
    return { error: null, isValid: true };
  }, [savingsWithdrawMode, savingsWithdrawInput, savingsShares, savingsNumeric, savingsAssetsWei]);

  async function handleCopyDelegation() {
    const valueToCopy = isDelegated7702 && merchantCode ? merchantCode : ENV.contracts.merchantAccount7702;
    try {
      await navigator.clipboard.writeText(valueToCopy);
      setCopiedDelegation(true);
      setTimeout(() => setCopiedDelegation(false), 1600);
    } catch {
      // Clipboard API tidak tersedia
    }
  }

  // HANDLER 1: Simulasikan Distribusi Yield (+Rp 5.000)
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
        title: `Distribusi Yield +${formatIDR(payload.data.yieldAmountIDR, false)} Terkonfirmasi`,
        detail: `Total aset vault meningkat dari ${formatIDR(payload.data.totalAssetsBeforeIDR)} menjadi ${formatIDR(payload.data.totalAssetsAfterIDR)} (${payload.data.method}).`,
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

  // HANDLER 2: Kirim Dana Operasional (Gasless via EIP-2612)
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
        throw new Error(payload.error || 'Gagal mengirim dana operasional secara gasless.');
      }

      setActionNotice({
        type: 'success',
        title: `Operasional ${formatIDR(payload.data.amountIDR)} Terkirim (Gasless)`,
        detail: `Tujuan ${shortenAddress(payload.data.toAddress, 6)} · Sisa saldo cair: ${formatIDR(payload.data.remainingOperationalIDR)}.`,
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

  // HANDLER 3: Tarik Tabungan ERC-4626 (redeem / withdraw)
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
        title: 'Transaksi Penarikan ERC-4626 Dikirim',
        detail: 'Menunggu konfirmasi blok Base Sepolia. IDRX cair dikirim langsung ke EOA merchant.',
        txUrl: getBaseScanTxUrl(hash),
      });
      setShowSavingsModal(false);
      setSavingsWithdrawInput('');
    } catch (error) {
      setActionNotice({
        type: 'error',
        title: 'Penarikan Tabungan Dibatalkan / Gagal',
        detail: error instanceof Error ? error.message : 'Transaksi ditolak oleh dompet.',
      });
    }
  }

  // HANDLER 4: Setor / Klaim SPT dari TaxEscrowVault
  async function handleSettleTaxCycle() {
    if (!canSettleTaxNow) return;
    if (!canWalletSettleTax) {
      setActionNotice({
        type: 'error',
        title: 'Otorisasi Pemilik Diperlukan',
        detail: `Hubungkan dompet Merchant (${shortenAddress(merchantAddress, 6)}) atau Settlement SPT (${shortenAddress(taxSettlementRecipient, 6)}) untuk mencairkan Siklus #${nextUnsettledCycleId.toString()}.`,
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
        title: `Settlement SPT Siklus #${nextUnsettledCycleId.toString()} Dikirim`,
        detail: `Dana pajak disalurkan ke ${shortenAddress(taxSettlementRecipient, 6)}.`,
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
    <div className="space-y-4">
      {/* Inline Action Notification Banner */}
      {actionNotice && (
        <div
          className={`flex items-start justify-between gap-4 rounded-xl border p-4 text-xs ${
            actionNotice.type === 'success'
              ? 'border-[#10B981]/30 bg-[#10B981]/[0.08] text-[#FAFAFA]'
              : 'border-rose-500/30 bg-rose-500/[0.08] text-rose-100'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {actionNotice.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#10B981]" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            )}
            <div>
              <p className="font-semibold">{actionNotice.title}</p>
              <p className="mt-0.5 text-[#A1A1AA]">{actionNotice.detail}</p>
              {(actionNotice.txUrl || actionNotice.secondaryTxUrl) && (
                <div className="mt-2 flex flex-wrap gap-4 font-mono">
                  {actionNotice.txUrl && (
                    <a
                      href={actionNotice.txUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#10B981] hover:underline"
                    >
                      BaseScan Sepolia
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {actionNotice.secondaryTxUrl && (
                    <a
                      href={actionNotice.secondaryTxUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#A1A1AA] hover:text-[#FAFAFA] hover:underline"
                    >
                      Tx EIP-2612 Permit
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="rounded p-1 text-[#71717A] transition-colors hover:bg-white/[0.06] hover:text-[#FAFAFA]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* BENTO ROW 1: HERO METRIC & SEGMENTED PORTFOLIO COMPOSITION          */}
      {/* =================================================================== */}
      <section className="rounded-xl border border-white/[0.08] bg-[#111113] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-widest text-[#71717A]">
              Total Aset Terkelola · Live Base Sepolia
            </p>
            <p className="mt-1.5 font-mono text-3xl font-semibold tracking-tight tabular-nums text-[#FAFAFA] sm:text-4xl">
              {formatWeiToIDR(totalPortfolioWei)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Clickable 0xef0100... EIP-7702 Delegation Bytecode Badge */}
            <button
              type="button"
              onClick={handleCopyDelegation}
              title={
                isDelegated7702
                  ? 'Klik untuk menyalin delegation designator EIP-7702 (0xef0100...)'
                  : 'EOA belum terdelegasi; klik untuk menyalin alamat implementasi'
              }
              className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 font-mono text-[11px] transition-colors ${
                isDelegated7702
                  ? 'border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981] hover:border-[#10B981]/60'
                  : 'border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[#F59E0B] hover:border-[#F59E0B]/60'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isDelegated7702 ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
                }`}
              />
              <span>
                {copiedDelegation
                  ? 'Bytecode Tersalin'
                  : isDelegated7702
                    ? `0xef0100${ENV.contracts.merchantAccount7702.slice(2, 6)}...${ENV.contracts.merchantAccount7702.slice(-4)}`
                    : 'EIP-7702 Belum Aktif'}
              </span>
              {copiedDelegation ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3 opacity-70" />}
            </button>

            <button
              type="button"
              onClick={refreshAllOnChainData}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#09090B] px-3 py-1.5 font-mono text-[11px] text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
            >
              <RefreshCw className={`h-3 w-3 ${isFetching || isLoadingLogs ? 'animate-spin' : ''}`} />
              <span>Sync RPC</span>
            </button>
          </div>
        </div>

        {/* Live Segmented Portfolio Composition Bar */}
        <div className="mt-6">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[#18181B]">
            {totalPortfolioNum > 0 && (
              <>
                <div
                  style={{ width: `${portfolioPct.op}%` }}
                  className="h-full bg-[#E4E4E7] transition-all duration-500"
                />
                <div
                  style={{ width: `${portfolioPct.savings}%` }}
                  className="h-full border-l border-[#111113] bg-[#10B981] transition-all duration-500"
                />
                <div
                  style={{ width: `${Math.max(portfolioPct.tax, taxNum > 0 ? 1 : 0)}%` }}
                  className="h-full border-l border-[#111113] bg-[#F59E0B] transition-all duration-500"
                />
              </>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1.5 font-mono text-[11px] tabular-nums text-[#A1A1AA]">
            <span className="inline-flex items-center gap-2">
              <span className="h-2 w-2 rounded-sm bg-[#E4E4E7]" />
              Operasional {portfolioPct.op.toFixed(1)}%
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2 w-2 rounded-sm bg-[#10B981]" />
              Tabungan sIDRX {portfolioPct.savings.toFixed(1)}%
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2 w-2 rounded-sm bg-[#F59E0B]" />
              Escrow Pajak {portfolioPct.tax.toFixed(2)}%
            </span>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* BENTO ROW 2: 3 TREASURY POCKET CARDS                                */}
      {/* =================================================================== */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* CARD 1: Operasional (20%) */}
        <article className="terminal-surface-hover flex flex-col justify-between rounded-xl p-5">
          <div>
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                01 · Operasional Cair
              </span>
              <span className="rounded border border-white/[0.1] bg-[#09090B] px-2 py-0.5 font-mono text-[10px] text-[#E4E4E7]">
                20.0%
              </span>
            </div>

            <p className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums text-[#FAFAFA]">
              {formatWeiToIDR(operationalWei)}
            </p>

            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06] text-xs">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Dompet EOA</span>
                <span className="font-mono text-[#E4E4E7]">{shortenAddress(merchantAddress, 5)}</span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Jalur Pengiriman</span>
                <span className="font-mono text-[#A1A1AA]">EIP-2612 Gasless</span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Status Akses</span>
                <span className="font-mono text-[#10B981]">Likuid Instan</span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-2">
            <button
              type="button"
              disabled={operationalWei === 0n}
              onClick={() => setShowOperationalModal(true)}
              className="w-full rounded-lg border border-white/[0.14] bg-[#18181B] px-3.5 py-2.5 text-xs font-medium text-[#FAFAFA] transition-colors hover:border-white/30 hover:bg-[#27272A] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Kirim Operasional (Gasless)
            </button>
          </div>
        </article>

        {/* CARD 2: Tabungan Yield sIDRX (79.5%) */}
        <article className="terminal-surface-hover flex flex-col justify-between rounded-xl p-5">
          <div>
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                02 · Tabungan Yield sIDRX
              </span>
              <span className="rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] text-[#10B981]">
                79.5% · ERC-4626
              </span>
            </div>

            <p className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums text-[#FAFAFA]">
              {formatWeiToIDR(savingsAssetsWei)}
            </p>

            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06] text-xs">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Est. Yield ({ENV.estimatedApyPercent}% p.a.)</span>
                <span className="font-mono tabular-nums text-[#10B981]">
                  +{formatIDR(estimatedDailyYieldIDR)}/hr
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Imbal Hasil On-Chain</span>
                <span className="font-mono font-medium tabular-nums text-[#10B981]">
                  +{formatWeiToIDR(realizedYieldWei)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Total Yield Vault</span>
                <span className="font-mono tabular-nums text-[#A1A1AA]">
                  {formatWeiToIDR(protocolTotalYieldWei)}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 space-y-2 pt-2">
            <button
              type="button"
              disabled={isSimulatingYield || savingsShares === 0n}
              onClick={handleSimulateYield}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#10B981] px-3.5 py-2.5 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#34D399] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isSimulatingYield ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Menyuntikkan Yield...</span>
                </>
              ) : (
                <span>Simulasikan Distribusi Yield (+Rp 5.000)</span>
              )}
            </button>

            <button
              type="button"
              disabled={savingsShares === 0n}
              onClick={() => setShowSavingsModal(true)}
              className="w-full rounded-lg border border-white/[0.1] bg-transparent px-3.5 py-2 font-mono text-[11px] font-medium text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Tarik Tabungan (
              {Number(formatUnits(savingsShares, 21)).toLocaleString('id-ID', {
                maximumFractionDigits: 2,
              })}{' '}
              sIDRX)
            </button>
          </div>
        </article>

        {/* CARD 3: Escrow Pajak PPh 0.5% */}
        <article className="terminal-surface-hover flex flex-col justify-between rounded-xl p-5">
          <div>
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                03 · Escrow Pajak PPh
              </span>
              <span className="rounded border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2 py-0.5 font-mono text-[10px] text-[#F59E0B]">
                0.5% · PP 55/2022
              </span>
            </div>

            <p className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums text-[#FAFAFA]">
              {formatWeiToIDR(taxLockedWei)}
            </p>

            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06] text-xs">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Siklus Masa Pajak</span>
                <span className="font-mono tabular-nums text-[#E4E4E7]">
                  {hasActiveTaxCycle
                    ? `#${nextUnsettledCycleId.toString()} · ${formatWeiToIDR(activeCycleAmountWei)}`
                    : 'Belum Ada'}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Countdown SPT</span>
                <span
                  className={`font-mono font-medium tabular-nums ${
                    taxCountdown.isUnlocked ? 'text-[#10B981]' : 'text-[#F59E0B]'
                  }`}
                >
                  {taxCountdown.label}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-[#71717A]">Tanggal Buka Kunci</span>
                <span className="font-mono tabular-nums text-[#A1A1AA]">
                  {taxCountdown.unlockDateFormatted}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-2">
            <button
              type="button"
              disabled={!canSettleTaxNow || isWalletSigning || isWalletTxConfirming}
              onClick={handleSettleTaxCycle}
              title={
                canSettleTaxNow
                  ? 'Cairkan dana siklus masa pajak yang telah jatuh tempo untuk pelaporan SPT'
                  : 'Terkunci 30 hari kalender sesuai PPh Final UMKM 0,5% (PP 55/2022) hingga jatuh tempo SPT.'
              }
              className={`flex w-full items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 text-xs font-medium transition-colors ${
                canSettleTaxNow
                  ? 'bg-[#F59E0B] font-semibold text-[#09090B] hover:bg-amber-400'
                  : 'cursor-not-allowed border border-white/[0.08] bg-[#09090B] text-[#71717A]'
              }`}
            >
              {isWalletSigning || isWalletTxConfirming ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Memproses Settlement SPT...</span>
                </>
              ) : canSettleTaxNow ? (
                <span>Setor / Klaim SPT (Siklus #{nextUnsettledCycleId.toString()})</span>
              ) : (
                <>
                  <Lock className="h-3 w-3 text-[#F59E0B]/70" />
                  <span>Setor / Klaim SPT (Terkunci 30 Hari)</span>
                </>
              )}
            </button>

            {!canSettleTaxNow && (
              <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-[#71717A]">
                <Info className="mt-0.5 h-3 w-3 shrink-0 text-[#F59E0B]/70" />
                <span>
                  Cadangan PPh 0,5% terkunci 30 hari hingga SPT ke{' '}
                  <span className="font-mono text-[#A1A1AA]">{shortenAddress(taxSettlementRecipient)}</span>.
                </span>
              </p>
            )}
          </div>
        </article>
      </div>

      {/* =================================================================== */}
      {/* BENTO ROW 3: FINANCIAL AUDIT LEDGER TABLE                           */}
      {/* =================================================================== */}
      <section className="rounded-xl border border-white/[0.08] bg-[#111113] p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-widest text-[#71717A]">
              On-Chain Ledger
            </p>
            <h2 className="mt-0.5 text-base font-semibold tracking-tight text-[#FAFAFA]">
              Log Pembagian Dana Otomatis
            </h2>
          </div>
          <span className="rounded border border-white/[0.08] bg-[#09090B] px-2.5 py-1 font-mono text-[11px] tabular-nums text-[#A1A1AA]">
            {mergedTransactions.length} Entri
          </span>
        </div>

        {mergedTransactions.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/[0.08] py-10 text-center text-xs text-[#71717A]">
            Belum ada entri ledger tercatat. Jalankan simulasi pembayaran pada tab{' '}
            <span className="font-medium text-[#FAFAFA]">Kasir QRIS</span>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[740px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                  <th className="pb-3 text-left font-medium">Waktu / Blok</th>
                  <th className="pb-3 text-right font-medium">Bruto QRIS</th>
                  <th className="pb-3 text-right font-medium">Operasional (20%)</th>
                  <th className="pb-3 text-right font-medium">Tabungan (79.5%)</th>
                  <th className="pb-3 text-right font-medium">Pajak PPh (0.5%)</th>
                  <th className="pb-3 pl-4 text-left font-medium">Tipe</th>
                  <th className="pb-3 text-right font-medium">BaseScan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {mergedTransactions.map((tx) => (
                  <tr key={tx.splitTxHash} className="transition-colors hover:bg-white/[0.02]">
                    <td className="py-3 font-mono tabular-nums text-[#A1A1AA]">
                      {tx.timestamp.startsWith('Block')
                        ? tx.timestamp
                        : new Date(tx.timestamp).toLocaleTimeString('id-ID')}
                    </td>
                    <td className="py-3 text-right font-mono font-semibold tabular-nums text-[#FAFAFA]">
                      {formatIDR(tx.breakdown.grossIDR)}
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-[#E4E4E7]">
                      {formatIDR(tx.breakdown.operationalIDR)}
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-[#10B981]">
                      {formatIDR(tx.breakdown.savingsYieldIDR)}
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-[#F59E0B]">
                      {formatIDR(tx.breakdown.taxPPhIDR)}
                    </td>
                    <td className="py-3 pl-4">
                      <span className="inline-flex rounded border border-white/[0.1] bg-[#09090B] px-2 py-0.5 font-mono text-[10px] text-[#A1A1AA]">
                        {tx.txType === 'eip7702' ? 'EIP-7702' : 'On-Chain'}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      <a
                        href={tx.explorerUrls.splitTx}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#09090B] px-2 py-1 font-mono text-[11px] text-[#E4E4E7] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
                      >
                        <span>{shortenAddress(tx.splitTxHash, 5)}</span>
                        <ExternalLink className="h-3 w-3 text-[#71717A]" />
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
      {/* MODAL 1: KIRIM DANA OPERASIONAL (GASLESS VIA EIP-2612)              */}
      {/* =================================================================== */}
      {showOperationalModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
          onClick={() => !isSendingOperational && setShowOperationalModal(false)}
        >
          <div
            className="w-full max-w-md animate-modal-in rounded-xl border border-white/[0.12] bg-[#111113] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-white/[0.06] pb-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-widest text-[#71717A]">
                  EIP-2612 Permit · 0 ETH Gas
                </p>
                <h3 className="mt-0.5 text-base font-semibold text-[#FAFAFA]">
                  Kirim Dana Operasional
                </h3>
              </div>
              <button
                type="button"
                disabled={isSendingOperational}
                onClick={() => setShowOperationalModal(false)}
                className="rounded-md p-1 text-[#71717A] transition-colors hover:bg-white/[0.06] hover:text-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#09090B] px-3.5 py-2.5 text-xs">
                <span className="text-[#A1A1AA]">Saldo Cair Tersedia</span>
                <span className="font-mono font-semibold tabular-nums text-[#FAFAFA]">
                  {formatWeiToIDR(operationalWei)}
                </span>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                    Alamat Penerima
                  </label>
                  <button
                    type="button"
                    onClick={() => setOpRecipient(SAMPLE_SUPPLIER_ADDRESS)}
                    className="font-mono text-[11px] text-[#10B981] hover:underline"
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
                  className={`w-full rounded-lg border bg-[#09090B] px-3.5 py-2.5 font-mono text-xs text-[#FAFAFA] outline-none transition-colors ${
                    opValidation.recipientError
                      ? 'border-rose-500/60 focus:border-rose-500'
                      : 'border-white/[0.1] focus:border-white/30'
                  }`}
                />
                {opValidation.recipientError && (
                  <p className="mt-1 text-[11px] text-rose-400">{opValidation.recipientError}</p>
                )}
              </div>

              <div>
                <label className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                  Nominal Pengiriman (IDR)
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-sm text-[#71717A]">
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
                    className={`w-full rounded-lg border bg-[#09090B] py-2.5 pl-10 pr-3.5 font-mono text-sm font-semibold tabular-nums text-[#FAFAFA] outline-none transition-colors ${
                      opValidation.amountError
                        ? 'border-rose-500/60 focus:border-rose-500'
                        : 'border-white/[0.1] focus:border-white/30'
                    }`}
                  />
                </div>
                {opValidation.amountError && (
                  <p className="mt-1 text-[11px] text-rose-400">{opValidation.amountError}</p>
                )}

                <div className="mt-2 grid grid-cols-3 gap-1.5">
                  {[0.25, 0.5, 1].map((pct) => {
                    const val = Math.floor(operationalNum * pct);
                    return (
                      <button
                        key={pct}
                        type="button"
                        disabled={isSendingOperational || operationalNum <= 0}
                        onClick={() => setOpAmountInput(String(val > 0 ? val : operationalNum))}
                        className="rounded-md border border-white/[0.08] bg-[#09090B] py-1.5 font-mono text-[11px] text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
                      >
                        {pct === 1 ? '100% Maks' : `${pct * 100}%`}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                disabled={isSendingOperational || !opValidation.isValid}
                onClick={handleSubmitOperationalTransfer}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#FAFAFA] px-4 py-3 text-xs font-semibold text-[#09090B] transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isSendingOperational ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Mengirim via Relayer...</span>
                  </>
                ) : (
                  <span>Konfirmasi Kirim Operasional (Rp 0 Gas)</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 2: TARIK TABUNGAN ERC-4626 (sIDRX WITHDRAW / REDEEM)          */}
      {/* =================================================================== */}
      {showSavingsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
          onClick={() => !isWalletSigning && setShowSavingsModal(false)}
        >
          <div
            className="w-full max-w-md animate-modal-in rounded-xl border border-white/[0.12] bg-[#111113] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-white/[0.06] pb-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                  ERC-4626 Non-Custodial Vault
                </p>
                <h3 className="mt-0.5 text-base font-semibold text-[#FAFAFA]">
                  Tarik Tabungan (`sIDRX`)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowSavingsModal(false)}
                className="rounded-md p-1 text-[#71717A] transition-colors hover:bg-white/[0.06] hover:text-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.06] bg-[#09090B] px-3.5 text-xs">
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#71717A]">Saldo Shares</span>
                  <span className="font-mono tabular-nums text-[#E4E4E7]">
                    {Number(formatUnits(savingsShares, 21)).toLocaleString('id-ID', {
                      maximumFractionDigits: 4,
                    })}{' '}
                    sIDRX
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#71717A]">Nilai Aset Cair</span>
                  <span className="font-mono font-semibold tabular-nums text-[#FAFAFA]">
                    {formatWeiToIDR(savingsAssetsWei)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#71717A]">Yield Terealisasi</span>
                  <span className="font-mono tabular-nums text-[#10B981]">
                    +{formatWeiToIDR(realizedYieldWei)}
                  </span>
                </div>
              </div>

              {/* Segmented Mode Control */}
              <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
                <button
                  type="button"
                  onClick={() => setSavingsWithdrawMode('redeem')}
                  className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                    savingsWithdrawMode === 'redeem'
                      ? 'bg-[#FAFAFA] text-[#09090B]'
                      : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
                  }`}
                >
                  Redeem 100% Shares
                </button>
                <button
                  type="button"
                  onClick={() => setSavingsWithdrawMode('withdraw')}
                  className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                    savingsWithdrawMode === 'withdraw'
                      ? 'bg-[#FAFAFA] text-[#09090B]'
                      : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
                  }`}
                >
                  Withdraw Nominal
                </button>
              </div>

              {savingsWithdrawMode === 'withdraw' && (
                <div>
                  <label className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                    Nominal Penarikan (IDR)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-sm text-[#71717A]">
                      Rp
                    </span>
                    <input
                      type="number"
                      min="1"
                      step="any"
                      value={savingsWithdrawInput}
                      onChange={(e) => setSavingsWithdrawInput(e.target.value)}
                      placeholder="50000"
                      className={`w-full rounded-lg border bg-[#09090B] py-2.5 pl-10 pr-3.5 font-mono text-sm font-semibold tabular-nums text-[#FAFAFA] outline-none transition-colors ${
                        savingsValidation.error
                          ? 'border-rose-500/60 focus:border-rose-500'
                          : 'border-white/[0.1] focus:border-[#10B981]'
                      }`}
                    />
                  </div>
                  {savingsValidation.error && (
                    <p className="mt-1 text-[11px] text-rose-400">{savingsValidation.error}</p>
                  )}
                </div>
              )}

              {!isConnectedAsMerchant ? (
                <div className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/[0.08] p-3.5 text-xs">
                  <p className="font-semibold text-[#F59E0B]">Akses Eksklusif Pemilik EOA</p>
                  <p className="mt-1 leading-relaxed text-[#A1A1AA]">
                    Relayer tidak berwenang menarik shares `sIDRX` merchant. Hubungkan dompet{' '}
                    <span className="font-mono text-[#FAFAFA]">{shortenAddress(merchantAddress, 6)}</span>{' '}
                    pada bar atas untuk menandatangani{' '}
                    <code className="font-mono text-[#FAFAFA]">{savingsWithdrawMode}()</code> langsung di
                    Base Sepolia.
                  </p>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isWalletSigning || isWalletTxConfirming || !savingsValidation.isValid}
                  onClick={handleWalletSavingsWithdraw}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#10B981] px-4 py-3 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#34D399] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {isWalletSigning || isWalletTxConfirming ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Menunggu Konfirmasi Base Sepolia...</span>
                    </>
                  ) : (
                    <span>
                      {savingsWithdrawMode === 'redeem'
                        ? `Redeem Semua (${formatWeiToIDR(savingsAssetsWei)})`
                        : 'Eksekusi Withdraw ERC-4626'}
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
