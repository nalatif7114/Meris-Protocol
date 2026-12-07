import { useEffect, useMemo, useState } from 'react';
import { useAccount, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { isAddress, type Address } from 'viem';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  LogOut,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { LandingOverview } from './components/LandingOverview';
import { MerchantOnboardingModal } from './components/MerchantOnboardingModal';
import { QrisCashierTab } from './components/QrisCashierTab';
import { VaultDashboardTab } from './components/VaultDashboardTab';
import { WorkingCapitalTab } from './components/WorkingCapitalTab';
import { getResolvedContracts } from './config/contracts';
import { ENV, getBaseScanAddressUrl, isConfiguredAddress } from './config/wagmi';
import type {
  RelayerHealthResponse,
  SplitTransactionItem,
  StoredMerchantProfile,
} from './types/kora';
import { shortenAddress } from './utils/format';

type ActiveTab = 'overview' | 'cashier' | 'vault' | 'credit';

const STORAGE_MERCHANTS_KEY = 'kora_payfi_merchants_v1';
const STORAGE_ACTIVE_MERCHANT_KEY = 'kora_payfi_active_merchant_v1';

function loadStoredMerchants(): StoredMerchantProfile[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_MERCHANTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredMerchantProfile =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as StoredMerchantProfile).address === 'string' &&
        isAddress((item as StoredMerchantProfile).address)
    );
  } catch {
    return [];
  }
}

function loadInitialActiveMerchant(): string {
  try {
    const savedActive = window.localStorage.getItem(STORAGE_ACTIVE_MERCHANT_KEY);
    if (savedActive && isAddress(savedActive)) return savedActive;
  } catch {
    // Ignore storage read error
  }
  return isConfiguredAddress(ENV.demoMerchantAddress) ? ENV.demoMerchantAddress : '';
}

export default function App() {
  const { address: connectedAddress, isConnected, chainId } = useAccount();
  const { connectors, connect, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  // Default landing view is Product Overview
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [cashierPresetIDR, setCashierPresetIDR] = useState<number | null>(null);

  const [relayerHealth, setRelayerHealth] = useState<RelayerHealthResponse | null>(null);
  const [savedMerchants, setSavedMerchants] = useState<StoredMerchantProfile[]>(() =>
    loadStoredMerchants()
  );
  const [customMerchantInput, setCustomMerchantInput] = useState<string>(() =>
    loadInitialActiveMerchant()
  );
  const [isEditingMerchant, setIsEditingMerchant] = useState(false);
  const [isOnboardingModalOpen, setIsOnboardingModalOpen] = useState(false);
  const [copiedMerchant, setCopiedMerchant] = useState(false);
  const [sessionTransactions, setSessionTransactions] = useState<SplitTransactionItem[]>([]);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const resolvedContracts = getResolvedContracts(
    relayerHealth?.contracts?.merchantCreditLine ?? null,
    relayerHealth?.contracts?.koraSwapRouter ?? null,
    relayerHealth?.contracts?.mockUsdc ?? null
  );

  const activeMerchantAddress: Address = isAddress(customMerchantInput)
    ? customMerchantInput
    : connectedAddress ??
      (isConfiguredAddress(ENV.demoMerchantAddress)
        ? ENV.demoMerchantAddress
        : resolvedContracts.merchantAccount7702);

  // Persist saved merchants & active merchant selection in localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_MERCHANTS_KEY, JSON.stringify(savedMerchants));
    } catch {
      // Ignore storage quota error
    }
  }, [savedMerchants]);

  useEffect(() => {
    if (!isConfiguredAddress(activeMerchantAddress)) return;
    try {
      window.localStorage.setItem(STORAGE_ACTIVE_MERCHANT_KEY, activeMerchantAddress);
    } catch {
      // Ignore storage error
    }
  }, [activeMerchantAddress]);

  useEffect(() => {
    async function loadRelayerInfo() {
      try {
        const res = await fetch(`${ENV.relayerApiUrl}/api/health`);
        if (!res.ok) return;
        const data = (await res.json()) as RelayerHealthResponse;
        setRelayerHealth(data);

        const demoAddr =
          data.demoMerchantAddress && isAddress(data.demoMerchantAddress)
            ? data.demoMerchantAddress
            : isConfiguredAddress(ENV.demoMerchantAddress)
              ? ENV.demoMerchantAddress
              : null;

        if (demoAddr) {
          setSavedMerchants((prev) => {
            const exists = prev.some((m) => m.address.toLowerCase() === demoAddr.toLowerCase());
            if (exists) return prev;
            return [
              {
                address: demoAddr,
                label: 'Warung Kopi Nusantara (Demo)',
                mode: 'demo',
                createdAt: new Date().toISOString(),
              },
              ...prev,
            ];
          });
          setCustomMerchantInput((prev) => (prev && isAddress(prev) ? prev : demoAddr));
        }
      } catch {
        setRelayerHealth(null);
      }
    }
    void loadRelayerInfo();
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
        setSessionTransactions(json.transactions ?? []);
      } catch {
        // Relayer offline; UI continues polling Base Sepolia RPC directly
      }
    }
    void loadHistory();
  }, [activeMerchantAddress]);

  const activeMerchantProfile = useMemo(
    () =>
      savedMerchants.find(
        (m) => m.address.toLowerCase() === activeMerchantAddress.toLowerCase()
      ) ?? null,
    [savedMerchants, activeMerchantAddress]
  );

  const liveExchangeRateIDR = useMemo(() => {
    const parsed = Number(relayerHealth?.exchangeRateIDR ?? 16_000);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 16_000;
  }, [relayerHealth?.exchangeRateIDR]);

  function handlePaymentSuccess(record: SplitTransactionItem) {
    setSessionTransactions((prev) => [
      record,
      ...prev.filter((tx) => tx.splitTxHash !== record.splitTxHash),
    ]);
    setRefreshTrigger((n) => n + 1);
  }

  function handleMerchantOnboarded(newMerchant: StoredMerchantProfile) {
    setSavedMerchants((prev) => [
      newMerchant,
      ...prev.filter((m) => m.address.toLowerCase() !== newMerchant.address.toLowerCase()),
    ]);
    setCustomMerchantInput(newMerchant.address);
    setSessionTransactions([]);
    setRefreshTrigger((n) => n + 1);
  }

  function handleRemoveStoredMerchant(targetAddress: Address) {
    setSavedMerchants((prev) => {
      const remaining = prev.filter(
        (m) => m.address.toLowerCase() !== targetAddress.toLowerCase()
      );
      if (
        activeMerchantAddress.toLowerCase() === targetAddress.toLowerCase() &&
        remaining.length > 0
      ) {
        setCustomMerchantInput(remaining[0].address);
      }
      return remaining;
    });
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
      // Clipboard API unavailable
    }
  }

  const wrongNetwork = isConnected && chainId !== baseSepolia.id;
  const relayerOnline = relayerHealth?.status === 'ok';
  const isOverview = activeTab === 'overview';

  return (
    <div className="min-h-screen bg-[#09090B] text-[#FAFAFA]">
      {isOverview ? (
        /* ================================================================= */
        /* 1. EDITORIAL PRODUCT NAVBAR (OVERVIEW MODE)                       */
        /* ================================================================= */
        <header className="sticky top-0 z-30 h-16 border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-md">
          <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
            {/* Left: Brand Mark KORA + PAYFI PROTOCOL */}
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="flex items-center gap-3 text-left transition-opacity hover:opacity-90"
            >
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#FAFAFA] font-mono text-xs font-bold tracking-tighter text-[#09090B]">
                K
              </div>
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-sm font-semibold tracking-wider text-[#FAFAFA]">
                  KORA
                </span>
                <span className="rounded border border-white/[0.08] bg-[#111113] px-2 py-0.5 font-mono text-[10px] tracking-widest text-[#A1A1AA]">
                  PAYFI PROTOCOL
                </span>
              </div>
            </button>

            {/* Center: Quick Section Anchor Navigation */}
            <nav aria-label="Navigasi Produk" className="hidden items-center gap-7 md:flex">
              <a
                href="#arsitektur"
                className="text-xs font-medium text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
              >
                Arsitektur
              </a>
              <a
                href="#simulator"
                className="text-xs font-medium text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
              >
                Simulator
              </a>
              <a
                href="#keamanan"
                className="text-xs font-medium text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
              >
                Keamanan
              </a>
              <a
                href="#kontrak"
                className="text-xs font-medium text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
              >
                Kontrak
              </a>
            </nav>

            {/* Right: High-Contrast Launch Terminal CTA */}
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => handleOpenTerminal('cashier')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#FAFAFA] px-4 py-2 text-xs font-semibold text-[#09090B] transition-colors hover:bg-zinc-200"
              >
                <span>Launch Terminal</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </header>
      ) : (
        /* ================================================================= */
        /* 2. OPERATIONAL TERMINAL COMMAND BAR (TERMINAL MODE)               */
        /* ================================================================= */
        <>
          <header className="sticky top-0 z-30 h-14 border-b border-white/[0.08] bg-[#09090B]/90 backdrop-blur-md">
            <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
              {/* Left: Back to Overview + Brand Mark */}
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setActiveTab('overview')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111113] px-2.5 py-1.5 text-xs font-medium text-[#A1A1AA] transition-colors hover:border-white/25 hover:text-[#FAFAFA]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Overview</span>
                </button>

                <span className="hidden h-4 w-px bg-white/[0.08] sm:inline-block" aria-hidden="true" />

                <div className="hidden items-center gap-2 sm:flex">
                  <div className="flex h-6 w-6 items-center justify-center rounded bg-[#FAFAFA] font-mono text-[11px] font-bold tracking-tighter text-[#09090B]">
                    K
                  </div>
                  <span className="font-mono text-xs font-semibold tracking-wider text-[#FAFAFA]">
                    KORA
                  </span>
                </div>
              </div>

              {/* Center: 3 Terminal Segmented Tabs (Desktop) */}
              <nav
                aria-label="Navigasi Terminal"
                className="hidden items-center rounded-lg border border-white/[0.08] bg-[#111113] p-0.5 md:flex"
              >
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

              {/* Right: Live Relayer Pulse, EOA Switcher + "+ Merchant Baru", Wallet */}
              <div className="flex items-center gap-2">
                <div
                  title={
                    relayerOnline && relayerHealth
                      ? `Relayer: ${relayerHealth.relayerAddress}`
                      : 'Backend Relayer tidak terjangkau'
                  }
                  className="hidden items-center gap-2 rounded-md border border-white/[0.08] bg-[#111113] px-2.5 py-1.5 font-mono text-[11px] tabular-nums xl:flex"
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

                {/* Active Merchant EOA Selector */}
                <div className="flex items-center rounded-md border border-white/[0.08] bg-[#111113] text-[11px]">
                  <span className="hidden border-r border-white/[0.06] px-2 py-1.5 font-mono text-[10px] uppercase tracking-wider text-[#71717A] sm:inline-block">
                    EOA
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyMerchant()}
                    title={
                      activeMerchantProfile
                        ? `${activeMerchantProfile.label} (${activeMerchantAddress})`
                        : 'Salin alamat EOA Merchant'
                    }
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
                    title="Pilih atau ubah EOA Merchant aktif"
                    className="border-l border-white/[0.06] px-2 py-1.5 text-[#71717A] transition-colors hover:text-[#FAFAFA]"
                  >
                    {isEditingMerchant ? <X className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
                  </button>
                </div>

                {/* Stage 7: 1-Click Self-Service Multi-Merchant Onboarding Trigger */}
                <button
                  type="button"
                  onClick={() => setIsOnboardingModalOpen(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#10B981]/35 bg-[#10B981]/10 px-2.5 py-1.5 text-xs font-medium text-[#10B981] transition-colors hover:border-[#10B981]/60 hover:bg-[#10B981]/20"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Merchant Baru</span>
                </button>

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
                  <div className="hidden items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111113] px-2.5 py-1.5 font-mono text-[11px] text-[#E4E4E7] lg:flex">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                    <span>{shortenAddress(connectedAddress, 4)}</span>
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
                    className="hidden rounded-md border border-white/[0.12] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-[#FAFAFA] transition-colors hover:border-white/25 hover:bg-[#27272A] disabled:opacity-50 lg:inline-flex"
                  >
                    {isConnecting ? 'Menghubungkan...' : 'Hubungkan'}
                  </button>
                )}
              </div>
            </div>
          </header>

          {/* Expandable Inline Merchant EOA Switcher + Saved Multi-Merchant Directory */}
          {isEditingMerchant && (
            <div className="border-b border-white/[0.08] bg-[#111113]">
              <div className="mx-auto max-w-6xl space-y-3 px-4 py-3 sm:px-6">
                {savedMerchants.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                      Daftar Merchant Tersimpan:
                    </span>
                    {savedMerchants.map((merchant) => {
                      const isCurrent =
                        merchant.address.toLowerCase() === activeMerchantAddress.toLowerCase();
                      return (
                        <div
                          key={merchant.address}
                          className={`inline-flex items-center rounded-md border text-xs transition-colors ${
                            isCurrent
                              ? 'border-[#10B981]/50 bg-[#10B981]/10 text-[#FAFAFA]'
                              : 'border-white/[0.08] bg-[#09090B] text-[#A1A1AA] hover:border-white/20 hover:text-[#FAFAFA]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setCustomMerchantInput(merchant.address);
                              setIsEditingMerchant(false);
                            }}
                            className="inline-flex items-center gap-2 px-2.5 py-1"
                          >
                            {isCurrent && <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />}
                            <span className="font-medium">{merchant.label}</span>
                            <span className="font-mono text-[11px] text-[#71717A]">
                              {shortenAddress(merchant.address, 4)}
                            </span>
                          </button>
                          {merchant.mode !== 'demo' && (
                            <button
                              type="button"
                              onClick={() => handleRemoveStoredMerchant(merchant.address)}
                              title="Hapus dari daftar lokal"
                              className="border-l border-white/[0.06] px-1.5 py-1 text-[#71717A] hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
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
            </div>
          )}
        </>
      )}

      {/* Main Content */}
      {isOverview ? (
        <div className="overview-atmosphere">
          <LandingOverview
            merchantAddress={activeMerchantAddress}
            relayerCreditLineAddress={relayerHealth?.contracts?.merchantCreditLine ?? null}
            onOpenTerminal={handleOpenTerminal}
          />
        </div>
      ) : (
        <main className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6">
          {/* Mobile 3-Segment Terminal Tabs */}
          <div className="mb-5 grid grid-cols-3 rounded-lg border border-white/[0.08] bg-[#111113] p-1 md:hidden">
            <button
              type="button"
              onClick={() => setActiveTab('cashier')}
              className={`rounded-md py-2 text-[11px] font-medium transition-colors ${
                activeTab === 'cashier' ? 'bg-[#FAFAFA] text-[#09090B]' : 'text-[#A1A1AA]'
              }`}
            >
              Kasir QRIS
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
              Modal Kerja
            </button>
          </div>

          {activeTab === 'cashier' && (
            <QrisCashierTab
              merchantAddress={activeMerchantAddress}
              merchantLabel={activeMerchantProfile?.label}
              exchangeRateIDR={liveExchangeRateIDR}
              presetAmountIDR={cashierPresetIDR}
              onPaymentSuccess={handlePaymentSuccess}
              onSwitchToVault={() => setActiveTab('vault')}
              onOpenOnboarding={() => setIsOnboardingModalOpen(true)}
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
      )}

      {/* Multi-Merchant EIP-7702 Self-Service Onboarding Modal */}
      <MerchantOnboardingModal
        isOpen={isOnboardingModalOpen}
        onClose={() => setIsOnboardingModalOpen(false)}
        merchantAccountImpl={
          relayerHealth?.contracts?.merchantAccount7702 ?? resolvedContracts.merchantAccount7702
        }
        existingCount={savedMerchants.length}
        onOnboardSuccess={handleMerchantOnboarded}
      />
    </div>
  );
}
