import { useEffect, useState } from 'react';
import { useAccount, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { isAddress, type Address } from 'viem';
import { ArrowRight, Check, Copy, ExternalLink, LogOut, Pencil, X } from 'lucide-react';
import { LandingOverview } from './components/LandingOverview';
import { QrisCashierTab } from './components/QrisCashierTab';
import { VaultDashboardTab } from './components/VaultDashboardTab';
import { WorkingCapitalTab } from './components/WorkingCapitalTab';
import { getResolvedContracts } from './config/contracts';
import { ENV, getBaseScanAddressUrl, isConfiguredAddress } from './config/wagmi';
import type { RelayerHealthResponse, SplitTransactionItem } from './types/kora';
import { shortenAddress } from './utils/format';

type ActiveTab = 'overview' | 'cashier' | 'vault' | 'credit';

export default function App() {
  const { address: connectedAddress, isConnected, chainId } = useAccount();
  const { connectors, connect, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  // Default pembuka adalah halaman Product Overview ('overview')
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [cashierPresetIDR, setCashierPresetIDR] = useState<number | null>(null);

  const [relayerHealth, setRelayerHealth] = useState<RelayerHealthResponse | null>(null);
  const [customMerchantInput, setCustomMerchantInput] = useState<string>(
    isConfiguredAddress(ENV.demoMerchantAddress) ? ENV.demoMerchantAddress : ''
  );
  const [isEditingMerchant, setIsEditingMerchant] = useState(false);
  const [copiedMerchant, setCopiedMerchant] = useState(false);
  const [sessionTransactions, setSessionTransactions] = useState<SplitTransactionItem[]>([]);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const resolvedContracts = getResolvedContracts(relayerHealth?.contracts?.merchantCreditLine ?? null);

  const activeMerchantAddress: Address = isAddress(customMerchantInput)
    ? customMerchantInput
    : connectedAddress ??
      (isConfiguredAddress(ENV.demoMerchantAddress)
        ? ENV.demoMerchantAddress
        : resolvedContracts.merchantAccount7702);

  useEffect(() => {
    async function loadRelayerInfo() {
      try {
        const res = await fetch(`${ENV.relayerApiUrl}/api/health`);
        if (!res.ok) return;
        const data = (await res.json()) as RelayerHealthResponse;
        setRelayerHealth(data);
        if (!customMerchantInput && data.demoMerchantAddress && isAddress(data.demoMerchantAddress)) {
          setCustomMerchantInput(data.demoMerchantAddress);
        }
      } catch {
        setRelayerHealth(null);
      }
    }
    void loadRelayerInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isConfiguredAddress(activeMerchantAddress)) return;
    async function loadHistory() {
      try {
        const res = await fetch(
          `${ENV.relayerApiUrl}/api/qris/transactions?merchant=${activeMerchantAddress}`
        );
        if (!res.ok) return;
        const json = (await res.json()) as { transactions?: SplitTransactionItem[] };
        if (json.transactions) {
          setSessionTransactions(json.transactions);
        }
      } catch {
        // Relayer offline; UI tetap membaca saldo langsung dari Base Sepolia RPC
      }
    }
    void loadHistory();
  }, [activeMerchantAddress]);

  function handlePaymentSuccess(record: SplitTransactionItem) {
    setSessionTransactions((prev) => [record, ...prev.filter((tx) => tx.splitTxHash !== record.splitTxHash)]);
    setRefreshTrigger((n) => n + 1);
  }

  function handleOpenTerminal(
    targetTab: 'cashier' | 'vault' | 'credit' = 'cashier',
    presetAmountIDR?: number
  ) {
    if (presetAmountIDR && presetAmountIDR > 0) {
      setCashierPresetIDR(presetAmountIDR);
    }
    setActiveTab(targetTab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleCopyMerchant() {
    if (!isConfiguredAddress(activeMerchantAddress)) return;
    try {
      await navigator.clipboard.writeText(activeMerchantAddress);
      setCopiedMerchant(true);
      setTimeout(() => setCopiedMerchant(false), 1600);
    } catch {
      // Clipboard API tidak tersedia
    }
  }

  const wrongNetwork = isConnected && chainId !== baseSepolia.id;
  const relayerOnline = relayerHealth?.status === 'ok';

  return (
    <div className="min-h-screen bg-[#09090B] text-[#FAFAFA]">
      {/* Minimalist 56px Top Command Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-white/[0.08] bg-[#09090B]/90 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          {/* Left: Brand Identity (klik kembali ke Overview) */}
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className="flex items-center gap-3 text-left transition-opacity hover:opacity-90"
          >
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#FAFAFA] font-mono text-xs font-bold tracking-tighter text-[#09090B]">
              K
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-semibold tracking-wider text-[#FAFAFA]">
                KORA
              </span>
              <span className="hidden rounded border border-white/[0.08] bg-[#111113] px-1.5 py-0.5 font-mono text-[10px] tracking-wider text-[#71717A] xl:inline-block">
                BASE SEPOLIA · 84532
              </span>
            </div>
          </button>

          {/* Center: Overview + 3 Terminal Segmented Tabs (Desktop) */}
          <nav
            aria-label="Navigasi Utama"
            className="hidden items-center rounded-lg border border-white/[0.08] bg-[#111113] p-0.5 md:flex"
          >
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'overview'
                  ? 'bg-[#FAFAFA] text-[#09090B]'
                  : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
              }`}
            >
              Overview
            </button>

            <span className="mx-1 h-3.5 w-px bg-white/[0.08]" aria-hidden="true" />

            <button
              type="button"
              onClick={() => setActiveTab('cashier')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'cashier'
                  ? 'bg-[#FAFAFA] text-[#09090B]'
                  : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
              }`}
            >
              Kasir QRIS
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('vault')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'vault'
                  ? 'bg-[#FAFAFA] text-[#09090B]'
                  : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
              }`}
            >
              Brankas Treasury
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('credit')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'credit'
                  ? 'bg-[#FAFAFA] text-[#09090B]'
                  : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
              }`}
            >
              Modal Kerja &amp; Otomasi
            </button>
          </nav>

          {/* Right: Live Relayer Pulse, EOA Switcher / Launch App CTA, Wallet */}
          <div className="flex items-center gap-2">
            <div
              title={
                relayerOnline && relayerHealth
                  ? `Relayer: ${relayerHealth.relayerAddress}`
                  : 'Backend Relayer tidak terjangkau'
              }
              className="hidden items-center gap-2 rounded-md border border-white/[0.08] bg-[#111113] px-2.5 py-1.5 font-mono text-[11px] tabular-nums lg:flex"
            >
              <span className="relative flex h-2 w-2">
                {relayerOnline && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#10B981] opacity-60" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    relayerOnline ? 'bg-[#10B981]' : 'bg-rose-500'
                  }`}
                />
              </span>
              <span className={relayerOnline ? 'text-[#A1A1AA]' : 'text-rose-400'}>
                {relayerOnline && relayerHealth
                  ? `${Number(relayerHealth.relayerBalanceETH).toFixed(4)} ETH`
                  : 'Relayer Offline'}
              </span>
            </div>

            {activeTab !== 'overview' && (
              <div className="flex items-center rounded-md border border-white/[0.08] bg-[#111113] text-[11px]">
                <span className="hidden border-r border-white/[0.06] px-2 py-1.5 font-mono text-[10px] uppercase tracking-wider text-[#71717A] sm:inline-block">
                  EOA
                </span>
                <button
                  type="button"
                  onClick={handleCopyMerchant}
                  title="Salin alamat EOA Merchant"
                  className="flex items-center gap-1.5 px-2.5 py-1.5 font-mono tabular-nums text-[#E4E4E7] transition-colors hover:text-[#FAFAFA]"
                >
                  <span>
                    {isConfiguredAddress(activeMerchantAddress)
                      ? shortenAddress(activeMerchantAddress, 4)
                      : 'Set EOA'}
                  </span>
                  {copiedMerchant ? (
                    <Check className="h-3 w-3 text-[#10B981]" />
                  ) : (
                    <Copy className="h-3 w-3 text-[#71717A]" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditingMerchant((v) => !v)}
                  title="Ubah alamat EOA Merchant aktif"
                  className="border-l border-white/[0.06] px-2 py-1.5 text-[#71717A] transition-colors hover:text-[#FAFAFA]"
                >
                  {isEditingMerchant ? <X className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
                </button>
              </div>
            )}

            {wrongNetwork && (
              <button
                type="button"
                onClick={() => switchChain({ chainId: baseSepolia.id })}
                className="rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2.5 py-1.5 text-xs font-medium text-[#F59E0B] transition-colors hover:bg-[#F59E0B]/20"
              >
                Base Sepolia
              </button>
            )}

            {isConnected && connectedAddress ? (
              <div className="flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111113] px-2.5 py-1.5 font-mono text-[11px] text-[#E4E4E7]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                <span className="hidden sm:inline">{shortenAddress(connectedAddress, 4)}</span>
                <button
                  type="button"
                  onClick={() => disconnect()}
                  title="Putuskan Dompet"
                  className="ml-0.5 text-[#71717A] transition-colors hover:text-rose-400"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isConnecting || connectors.length === 0}
                onClick={() => connect({ connector: connectors[0] })}
                className="rounded-md border border-white/[0.12] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#FAFAFA] transition-colors hover:border-white/25 hover:bg-[#27272A] disabled:opacity-50"
              >
                {isConnecting ? 'Menghubungkan...' : 'Hubungkan'}
              </button>
            )}

            {activeTab === 'overview' && (
              <button
                type="button"
                onClick={() => handleOpenTerminal('cashier')}
                className="inline-flex items-center gap-1 rounded-md bg-[#10B981] px-3 py-1.5 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#34D399]"
              >
                <span>Launch App</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Expandable Inline Merchant EOA Switcher Strip */}
      {isEditingMerchant && activeTab !== 'overview' && (
        <div className="border-b border-white/[0.08] bg-[#111113]">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
            <div className="flex flex-1 items-center gap-2.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#71717A]">
                Target EOA Merchant
              </span>
              <input
                type="text"
                value={customMerchantInput}
                onChange={(e) => setCustomMerchantInput(e.target.value.trim())}
                placeholder="0x... (Alamat EOA Merchant Base Sepolia)"
                className="min-w-[240px] flex-1 rounded-md border border-white/[0.1] bg-[#09090B] px-3 py-1.5 font-mono text-xs text-[#FAFAFA] outline-none transition-colors focus:border-white/30"
              />
            </div>
            <div className="flex items-center gap-3">
              {isConfiguredAddress(activeMerchantAddress) && (
                <a
                  href={getBaseScanAddressUrl(activeMerchantAddress)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  BaseScan
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setIsEditingMerchant(false)}
                className="rounded-md border border-white/[0.1] px-2.5 py-1 text-xs text-[#A1A1AA] hover:border-white/20 hover:text-[#FAFAFA]"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6">
        {/* Mobile 4-Segment Control Tabs */}
        <div className="mb-5 grid grid-cols-4 rounded-lg border border-white/[0.08] bg-[#111113] p-1 md:hidden">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`rounded-md py-2 text-[11px] font-medium transition-colors ${
              activeTab === 'overview' ? 'bg-[#FAFAFA] text-[#09090B]' : 'text-[#A1A1AA]'
            }`}
          >
            Overview
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('cashier')}
            className={`rounded-md py-2 text-[11px] font-medium transition-colors ${
              activeTab === 'cashier' ? 'bg-[#FAFAFA] text-[#09090B]' : 'text-[#A1A1AA]'
            }`}
          >
            Kasir
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('vault')}
            className={`rounded-md py-2 text-[11px] font-medium transition-colors ${
              activeTab === 'vault' ? 'bg-[#FAFAFA] text-[#09090B]' : 'text-[#A1A1AA]'
            }`}
          >
            Brankas
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('credit')}
            className={`rounded-md py-2 text-[11px] font-medium transition-colors ${
              activeTab === 'credit' ? 'bg-[#FAFAFA] text-[#09090B]' : 'text-[#A1A1AA]'
            }`}
          >
            Kredit
          </button>
        </div>

        {/* Active View */}
        {activeTab === 'overview' && (
          <LandingOverview
            merchantAddress={activeMerchantAddress}
            relayerOnline={relayerOnline}
            relayerCreditLineAddress={relayerHealth?.contracts?.merchantCreditLine ?? null}
            onOpenTerminal={handleOpenTerminal}
          />
        )}

        {activeTab === 'cashier' && (
          <QrisCashierTab
            merchantAddress={activeMerchantAddress}
            presetAmountIDR={cashierPresetIDR}
            onPaymentSuccess={handlePaymentSuccess}
            onSwitchToVault={() => setActiveTab('vault')}
          />
        )}

        {activeTab === 'vault' && (
          <VaultDashboardTab
            merchantAddress={activeMerchantAddress}
            sessionTransactions={sessionTransactions}
            refreshTrigger={refreshTrigger}
          />
        )}

        {activeTab === 'credit' && (
          <WorkingCapitalTab
            merchantAddress={activeMerchantAddress}
            relayerCreditLineAddress={relayerHealth?.contracts?.merchantCreditLine ?? null}
            refreshTrigger={refreshTrigger}
            onActionSuccess={() => setRefreshTrigger((n) => n + 1)}
          />
        )}
      </main>
    </div>
  );
}
