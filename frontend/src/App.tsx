import { useEffect, useState } from 'react';
import { useAccount, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { isAddress, type Address } from 'viem';
import {
  Activity,
  ExternalLink,
  Landmark,
  LogOut,
  QrCode,
  Radio,
  Wallet,
} from 'lucide-react';
import { QrisCashierTab } from './components/QrisCashierTab';
import { VaultDashboardTab } from './components/VaultDashboardTab';
import { ENV, getBaseScanAddressUrl, isConfiguredAddress } from './config/wagmi';
import type { RelayerHealthResponse, SplitTransactionItem } from './types/kora';
import { shortenAddress } from './utils/format';

type ActiveTab = 'cashier' | 'vault';

export default function App() {
  const { address: connectedAddress, isConnected, chainId } = useAccount();
  const { connectors, connect, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  const [activeTab, setActiveTab] = useState<ActiveTab>('cashier');
  const [relayerHealth, setRelayerHealth] = useState<RelayerHealthResponse | null>(null);
  const [customMerchantInput, setCustomMerchantInput] = useState<string>(
    isConfiguredAddress(ENV.demoMerchantAddress) ? ENV.demoMerchantAddress : ''
  );
  const [sessionTransactions, setSessionTransactions] = useState<SplitTransactionItem[]>([]);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Prioritas alamat merchant aktif: Input/Demo Merchant dari Relayer -> Dompet terhubung -> Env Demo
  const activeMerchantAddress: Address = isAddress(customMerchantInput)
    ? customMerchantInput
    : connectedAddress ?? ENV.demoMerchantAddress;

  // Muat status kesehatan Relayer & alamat Demo Merchant otomatis saat startup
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

  // Muat log riwayat simulasi dari Relayer API untuk merchant aktif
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

  const wrongNetwork = isConnected && chainId !== baseSepolia.id;

  return (
    <div className="min-h-screen pb-14">
      {/* Header Navigasi */}
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-sky-500 font-black text-slate-950 shadow-lg shadow-emerald-500/20">
              K
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white">Kora-PayFi</h1>
              <p className="text-xs text-slate-400">Programmable QRIS & Auto-Tax Escrow • Base Sepolia</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Status Relayer */}
            <div
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                relayerHealth?.status === 'ok'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              {relayerHealth?.status === 'ok'
                ? `Relayer Online (${Number(relayerHealth.relayerBalanceETH).toFixed(4)} ETH)`
                : 'Relayer Offline'}
            </div>

            {wrongNetwork && (
              <button
                type="button"
                onClick={() => switchChain({ chainId: baseSepolia.id })}
                className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                Pindah ke Base Sepolia
              </button>
            )}

            {isConnected && connectedAddress ? (
              <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs">
                <span className="font-mono text-slate-200">{shortenAddress(connectedAddress)}</span>
                <button
                  type="button"
                  onClick={() => disconnect()}
                  title="Putuskan Dompet"
                  className="text-slate-400 transition hover:text-rose-400"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isConnecting || connectors.length === 0}
                onClick={() => connect({ connector: connectors[0] })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:border-emerald-500/50 hover:bg-slate-700"
              >
                <Wallet className="h-3.5 w-3.5 text-emerald-400" />
                {isConnecting ? 'Menghubungkan...' : 'Hubungkan Dompet'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pt-6 sm:px-6">
        {/* Bar Pemilihan Alamat EOA Merchant Aktif */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex flex-1 flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Activity className="h-4 w-4 text-emerald-400" />
              EOA Merchant Aktif:
            </span>
            <input
              type="text"
              value={customMerchantInput}
              onChange={(e) => setCustomMerchantInput(e.target.value.trim())}
              placeholder="0x... (Alamat Demo Merchant EOA)"
              className="min-w-[260px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-200 outline-none focus:border-emerald-500"
            />
          </div>

          {isConfiguredAddress(activeMerchantAddress) && (
            <a
              href={getBaseScanAddressUrl(activeMerchantAddress)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:underline"
            >
              Inspeksi EOA di BaseScan
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        {/* Navigasi 2 Tab Utama */}
        <div className="mb-6 flex gap-2 rounded-xl border border-slate-800 bg-slate-900/80 p-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('cashier')}
            className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold transition ${
              activeTab === 'cashier'
                ? 'bg-emerald-500 text-slate-950 shadow-md'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <QrCode className="h-4 w-4" />
            Tab 1: Kasir QRIS Simulator
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('vault')}
            className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold transition ${
              activeTab === 'vault'
                ? 'bg-emerald-500 text-slate-950 shadow-md'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <Landmark className="h-4 w-4" />
            Tab 2: Brankas Keuangan UMKM (Real-Time)
          </button>
        </div>

        {/* Konten Tab Aktif */}
        {activeTab === 'cashier' ? (
          <QrisCashierTab
            merchantAddress={activeMerchantAddress}
            onPaymentSuccess={handlePaymentSuccess}
            onSwitchToVault={() => setActiveTab('vault')}
          />
        ) : (
          <VaultDashboardTab
            merchantAddress={activeMerchantAddress}
            sessionTransactions={sessionTransactions}
            refreshTrigger={refreshTrigger}
          />
        )}
      </main>
    </div>
  );
}
