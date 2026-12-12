import { useEffect, useMemo, useRef, useState } from 'react';
import { useAccount, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { isAddress, type Address } from 'viem';
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  LogOut,
  Menu,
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

function DrawnArrow() {
  return (
    <svg
      className="m-arrow"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8h10" />
      <path d="M9 4l4 4-4 4" />
    </svg>
  );
}

export default function App() {
  const { address: connectedAddress, isConnected, chainId } = useAccount();
  const { connectors, connect, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  // Default landing view is Product Overview
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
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
  const copyTimeoutRef = useRef<number | null>(null);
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
    setMobileMenuOpen(false);
    setActiveTab(targetTab);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function handleBackToOverview() {
    setMobileMenuOpen(false);
    setIsEditingMerchant(false);
    setActiveTab('overview');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  async function handleCopyMerchant() {
    if (!isConfiguredAddress(activeMerchantAddress)) return;
    try {
      await navigator.clipboard.writeText(activeMerchantAddress);
      setCopiedMerchant(true);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => {
        setCopiedMerchant(false);
        copyTimeoutRef.current = null;
      }, 1500);
    } catch {
      // Clipboard API unavailable
    }
  }

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const wrongNetwork = isConnected && chainId !== baseSepolia.id;
  const relayerOnline = relayerHealth?.status === 'ok';
  const isOverview = activeTab === 'overview';

  return (
    <div className="min-h-screen bg-[var(--g-main)] text-[var(--ink)]">
      {/* =================================================================== */}
      {/* FIXED OPAQUE HEADER (72px Desktop / 56px Mobile · Equal .kora-wrap) */}
      {/* =================================================================== */}
      <header className="kora-nav">
        <div className="kora-wrap flex h-full items-center justify-between gap-4">
          <a className="skip-link" href="#top">
            Langsung ke konten utama
          </a>

          {isOverview ? (
            <>
              {/* Brand Mark (600 weight permitted exclusively on .mark--initial per layout-v4.md §5) */}
              <a
                href="#top"
                onClick={(e) => {
                  e.preventDefault();
                  window.scrollTo({ top: 0, behavior: 'auto' });
                }}
                className="inline-flex min-h-[44px] items-center gap-3 text-[var(--ink)] no-underline"
              >
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--ink)] text-[15px] font-semibold leading-none text-[var(--g-main)]">
                  K
                </span>
                <span className="text-[20px] font-medium tracking-[-0.025em]">Kora PayFi</span>
              </a>

              {/* Centre Plain One-Word Section Anchors (nav--centre) */}
              <nav aria-label="Navigasi produk" className="hidden items-center gap-8 md:flex">
                <a href="#produk" className="kora-nav-link">
                  Produk
                </a>
                <a href="#simulator" className="kora-nav-link">
                  Simulator
                </a>
                <a href="#keamanan" className="kora-nav-link">
                  Keamanan
                </a>
                <a href="#kontrak" className="kora-nav-link">
                  Kontrak
                </a>
              </nav>

              {/* Right Main Action + Mobile Sheet Toggle */}
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleOpenTerminal('cashier')}
                  className="kora-btn kora-btn--primary hidden sm:inline-flex"
                >
                  <span>Buka terminal kasir</span>
                  <DrawnArrow />
                </button>

                <button
                  type="button"
                  aria-label="Menu navigasi"
                  aria-expanded={mobileMenuOpen}
                  onClick={() => setMobileMenuOpen((v) => !v)}
                  className="kora-btn kora-btn--secondary !px-0 w-[44px] md:hidden"
                >
                  {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Left: Back to Overview + Brand Mark */}
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={handleBackToOverview}
                  className="kora-nav-link gap-2 text-[var(--ink)]"
                >
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--ink)] text-[15px] font-semibold leading-none text-[var(--g-main)]">
                    K
                  </span>
                  <span className="hidden text-[18px] font-medium tracking-[-0.02em] sm:inline">
                    Kora
                  </span>
                </button>

                <span className="hidden h-4 w-px bg-[var(--line)] lg:inline-block" aria-hidden="true" />

                <button
                  type="button"
                  onClick={handleBackToOverview}
                  className="kora-nav-link hidden lg:inline-flex"
                >
                  Ringkasan produk
                </button>
              </div>

              {/* Centre: 3 Terminal Views with Drawn Underline & 2px Current Bar */}
              <nav aria-label="Navigasi terminal" className="hidden items-center gap-7 md:flex">
                <button
                  type="button"
                  aria-current={activeTab === 'cashier' ? 'page' : undefined}
                  onClick={() => setActiveTab('cashier')}
                  className="kora-nav-link"
                >
                  Kasir QRIS
                </button>
                <button
                  type="button"
                  aria-current={activeTab === 'vault' ? 'page' : undefined}
                  onClick={() => setActiveTab('vault')}
                  className="kora-nav-link"
                >
                  Brankas Treasury
                </button>
                <button
                  type="button"
                  aria-current={activeTab === 'credit' ? 'page' : undefined}
                  onClick={() => setActiveTab('credit')}
                  className="kora-nav-link"
                >
                  Modal Kerja
                </button>
              </nav>

              {/* Right: Relayer Telemetry, Merchant Switcher, "+ Merchant baru", Wallet */}
              <div className="flex items-center gap-2">
                <div
                  title={
                    relayerOnline && relayerHealth
                      ? `Sponsor gas aktif: ${relayerHealth.relayerAddress}`
                      : 'Relayer sedang luring'
                  }
                  className="hidden min-h-[44px] items-center gap-2 px-2 font-mono text-[13px] tabular-nums text-[var(--muted)] xl:flex"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      relayerOnline ? 'bg-[var(--action)]' : 'bg-rose-500'
                    }`}
                  />
                  <span>
                    {relayerOnline && relayerHealth
                      ? `${Number(relayerHealth.relayerBalanceETH).toFixed(4)} ETH`
                      : 'Relayer luring'}
                  </span>
                </div>

                {/* Active Merchant Selector Group (44px tap height) */}
                <div className="flex min-h-[44px] items-center rounded-[var(--r-btn)] border border-[var(--line-strong)] bg-[var(--g-alt)]">
                  <span
                    title={
                      activeMerchantProfile
                        ? `${activeMerchantProfile.label} (${activeMerchantAddress})`
                        : activeMerchantAddress
                    }
                    className="inline-flex min-h-[42px] items-center pl-3 pr-1.5 font-mono text-[13px] tabular-nums text-[var(--ink)]"
                  >
                    {isConfiguredAddress(activeMerchantAddress)
                      ? shortenAddress(activeMerchantAddress, 4)
                      : 'Pilih EOA'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyMerchant()}
                    disabled={!isConfiguredAddress(activeMerchantAddress)}
                    aria-label="Salin alamat EOA"
                    title="Salin alamat EOA"
                    className="inline-flex min-h-[42px] w-[34px] items-center justify-center text-[var(--muted)] transition-colors hover:text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {copiedMerchant ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label="Daftar akun merchant"
                    aria-expanded={isEditingMerchant}
                    onClick={() => setIsEditingMerchant((v) => !v)}
                    className="inline-flex min-h-[42px] w-[38px] items-center justify-center border-l border-[var(--line)] text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
                  >
                    {isEditingMerchant ? (
                      <X className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </button>
                </div>

                {/* Stage 7: 1-Click Self-Service Multi-Merchant Onboarding */}
                <button
                  type="button"
                  onClick={() => setIsOnboardingModalOpen(true)}
                  className="kora-btn kora-btn--primary !px-3.5 text-[14px]"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span className="hidden sm:inline">Merchant baru</span>
                </button>

                {wrongNetwork && (
                  <button
                    type="button"
                    onClick={() => switchChain({ chainId: baseSepolia.id })}
                    className="kora-btn kora-btn--secondary !px-3 text-[14px] text-[#E5A024]"
                  >
                    Pindah Base Sepolia
                  </button>
                )}

                {isConnected && connectedAddress ? (
                  <button
                    type="button"
                    onClick={() => disconnect()}
                    aria-label="Putuskan dompet terhubung"
                    title={`Terhubung: ${connectedAddress} (klik untuk putuskan)`}
                    className="kora-btn kora-btn--secondary hidden !px-3 font-mono text-[13px] tabular-nums lg:inline-flex"
                  >
                    <span className="h-2 w-2 rounded-full bg-[var(--action)]" />
                    <span>{shortenAddress(connectedAddress, 4)}</span>
                    <LogOut className="h-3.5 w-3.5 text-[var(--muted)]" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isConnecting || connectors.length === 0}
                    onClick={() => connect({ connector: connectors[0] })}
                    className="kora-btn kora-btn--secondary hidden !px-3.5 text-[14px] lg:inline-flex"
                  >
                    {isConnecting ? 'Menghubungkan...' : 'Hubungkan dompet'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </header>

      {/* Full-Screen Mobile Menu Sheet for Overview (< 768px, 56px rows per system.md §Nav) */}
      {isOverview && mobileMenuOpen && (
        <div className="fixed inset-x-0 bottom-0 top-[var(--nav)] z-40 flex flex-col justify-between bg-[var(--g-main)] px-6 py-6 md:hidden">
          <nav aria-label="Menu seluler" className="kora-rows">
            {[
              { href: '#produk', label: 'Produk' },
              { href: '#simulator', label: 'Simulator' },
              { href: '#keamanan', label: 'Keamanan' },
              { href: '#kontrak', label: 'Kontrak' },
            ].map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className="flex h-[56px] items-center text-[18px] font-medium text-[var(--ink)] no-underline"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <button
            type="button"
            onClick={() => handleOpenTerminal('cashier')}
            className="kora-btn kora-btn--primary w-full"
          >
            <span>Buka terminal kasir</span>
            <DrawnArrow />
          </button>
        </div>
      )}

      {/* Main Content Container */}
      <main id="top" className={isOverview ? '' : 'pt-[var(--nav)]'}>
        {/* Expandable Multi-Merchant Directory Bar in Terminal Mode */}
        {!isOverview && isEditingMerchant && (
          <section
            aria-label="Direktori akun merchant"
            className="ground-surface border-b border-[var(--line)] py-5"
          >
            <div className="kora-wrap space-y-4">
              {savedMerchants.length > 0 && (
                <div>
                  <p className="t-label mb-2.5">Akun kasir tersimpan di perangkat ini</p>
                  <div className="flex flex-wrap gap-2">
                    {savedMerchants.map((merchant) => {
                      const isCurrent =
                        merchant.address.toLowerCase() === activeMerchantAddress.toLowerCase();
                      return (
                        <div
                          key={merchant.address}
                          className={`inline-flex min-h-[44px] items-center rounded-[var(--r-btn)] border transition-colors ${
                            isCurrent
                              ? 'border-[var(--action)] bg-[#10B981]/10 text-[var(--ink)]'
                              : 'border-[var(--line-strong)] bg-[var(--g-main)] text-[var(--c-text)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setCustomMerchantInput(merchant.address);
                              setIsEditingMerchant(false);
                            }}
                            className="inline-flex min-h-[42px] items-center gap-2.5 px-3.5 text-[14px]"
                          >
                            {isCurrent && (
                              <span className="h-2 w-2 rounded-full bg-[var(--action)]" />
                            )}
                            <span className="font-medium">{merchant.label}</span>
                            <span className="font-mono text-[13px] tabular-nums text-[var(--muted)]">
                              {shortenAddress(merchant.address, 4)}
                            </span>
                          </button>
                          {merchant.mode !== 'demo' && (
                            <button
                              type="button"
                              aria-label={`Hapus ${merchant.label}`}
                              onClick={() => handleRemoveStoredMerchant(merchant.address)}
                              className="inline-flex min-h-[42px] w-[38px] items-center justify-center border-l border-[var(--line)] text-[var(--muted)] hover:text-rose-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label htmlFor="target-eoa-input" className="kora-field-label">
                    Alamat EOA merchant Base Sepolia
                  </label>
                  <input
                    id="target-eoa-input"
                    type="text"
                    value={customMerchantInput}
                    onChange={(e) => setCustomMerchantInput(e.target.value.trim())}
                    placeholder="0x..."
                    className="kora-input font-mono tabular-nums"
                  />
                </div>
                <div className="flex items-center gap-3">
                  {isConfiguredAddress(activeMerchantAddress) && (
                    <a
                      href={getBaseScanAddressUrl(activeMerchantAddress)}
                      target="_blank"
                      rel="noreferrer"
                      className="kora-btn kora-btn--secondary"
                    >
                      <span>Lihat di BaseScan</span>
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsEditingMerchant(false)}
                    className="kora-btn kora-btn--ink"
                  >
                    Tutup daftar
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {isOverview ? (
          <LandingOverview
            merchantAddress={activeMerchantAddress}
            relayerCreditLineAddress={relayerHealth?.contracts?.merchantCreditLine ?? null}
            relayerSwapRouterAddress={relayerHealth?.contracts?.koraSwapRouter ?? null}
            relayerMockUsdcAddress={relayerHealth?.contracts?.mockUsdc ?? null}
            exchangeRateIDR={liveExchangeRateIDR}
            onOpenTerminal={handleOpenTerminal}
          />
        ) : (
          <div className="kora-wrap pb-20 pt-8 sm:pt-10">
            {/* Mobile Terminal View Switcher (44px tap targets) */}
            <nav
              aria-label="Tab terminal seluler"
              className="mb-8 grid grid-cols-3 gap-2 border-b border-[var(--line)] pb-4 md:hidden"
            >
              <button
                type="button"
                aria-current={activeTab === 'cashier' ? 'page' : undefined}
                onClick={() => setActiveTab('cashier')}
                className={`min-h-[44px] rounded-[var(--r-btn)] px-2 text-[14px] font-medium transition-colors ${
                  activeTab === 'cashier'
                    ? 'bg-[var(--ink)] text-[var(--g-main)]'
                    : 'border border-[var(--line)] text-[var(--muted)]'
                }`}
              >
                Kasir QRIS
              </button>
              <button
                type="button"
                aria-current={activeTab === 'vault' ? 'page' : undefined}
                onClick={() => setActiveTab('vault')}
                className={`min-h-[44px] rounded-[var(--r-btn)] px-2 text-[14px] font-medium transition-colors ${
                  activeTab === 'vault'
                    ? 'bg-[var(--ink)] text-[var(--g-main)]'
                    : 'border border-[var(--line)] text-[var(--muted)]'
                }`}
              >
                Brankas
              </button>
              <button
                type="button"
                aria-current={activeTab === 'credit' ? 'page' : undefined}
                onClick={() => setActiveTab('credit')}
                className={`min-h-[44px] rounded-[var(--r-btn)] px-2 text-[14px] font-medium transition-colors ${
                  activeTab === 'credit'
                    ? 'bg-[var(--ink)] text-[var(--g-main)]'
                    : 'border border-[var(--line)] text-[var(--muted)]'
                }`}
              >
                Modal Kerja
              </button>
            </nav>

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
          </div>
        )}
      </main>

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
