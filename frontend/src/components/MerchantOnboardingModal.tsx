import { useEffect, useState } from 'react';
import {
  useAccount,
  useConnect,
  usePublicClient,
  useSignMessage,
  useSwitchChain,
} from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Sparkles,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import type { Address, Hex } from 'viem';
import { ENV } from '../config/wagmi';
import type {
  MerchantOnboardData,
  MerchantOnboardResponse,
  StoredMerchantProfile,
} from '../types/kora';
import { shortenAddress } from '../utils/format';

interface MerchantOnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  merchantAccountImpl: Address;
  existingCount: number;
  onOnboardSuccess: (merchant: StoredMerchantProfile) => void;
}

interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
}

interface RawSignedAuthResult {
  address?: Address;
  contractAddress?: Address;
  chainId?: number | string;
  nonce?: number | string;
  r?: Hex;
  s?: Hex;
  v?: number | string;
  yParity?: number | string;
}

export function MerchantOnboardingModal({
  isOpen,
  onClose,
  merchantAccountImpl,
  existingCount,
  onOnboardSuccess,
}: MerchantOnboardingModalProps) {
  const { address: connectedAddress, isConnected, chainId, connector } = useAccount();
  const { connectors, connect, isPending: isConnecting } = useConnect();
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const publicClient = usePublicClient({ chainId: baseSepolia.id });

  const [storeLabel, setStoreLabel] = useState<string>('');
  const [activeFlow, setActiveFlow] = useState<'wallet' | 'burner' | null>(null);
  const [progressStep, setProgressStep] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [onboardResult, setOnboardResult] = useState<MerchantOnboardData | null>(null);
  const [copiedNewAddr, setCopiedNewAddr] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setStoreLabel(`Gerai UMKM #${existingCount + 1}`);
      setActiveFlow(null);
      setProgressStep(null);
      setErrorMessage(null);
      setOnboardResult(null);
    }
  }, [isOpen, existingCount]);

  if (!isOpen) return null;

  const wrongNetwork = isConnected && chainId !== baseSepolia.id;
  const isBusy = activeFlow !== null;

  async function tryWalletSignAuthorization(walletAddr: Address): Promise<RawSignedAuthResult | null> {
    if (!connector || !publicClient) return null;
    try {
      const provider = (await connector.getProvider()) as Eip1193Provider | undefined;
      if (!provider?.request) return null;

      const nonce = await publicClient.getTransactionCount({ address: walletAddr });
      const result = (await provider.request({
        method: 'wallet_signAuthorization',
        params: [
          {
            contractAddress: merchantAccountImpl,
            address: merchantAccountImpl,
            chainId: `0x${baseSepolia.id.toString(16)}`,
            nonce: `0x${nonce.toString(16)}`,
          },
        ],
      })) as RawSignedAuthResult | null;

      if (result && result.r && result.s) {
        return {
          ...result,
          chainId: baseSepolia.id,
          nonce,
        };
      }
      return null;
    } catch {
      // Sebagian besar ekstensi browser standar belum membuka RPC wallet_signAuthorization;
      // lanjutkan secara mulus ke tanda tangan kepemilikan dompet EIP-191.
      return null;
    }
  }

  async function handleOnboardWithConnectedWallet() {
    if (!isConnected || !connectedAddress) {
      if (connectors[0]) connect({ connector: connectors[0] });
      return;
    }

    setActiveFlow('wallet');
    setErrorMessage(null);
    setOnboardResult(null);

    try {
      if (wrongNetwork) {
        setProgressStep('Meminta perpindahan jaringan ke Base Sepolia (84532)...');
        await switchChainAsync({ chainId: baseSepolia.id });
      }

      setProgressStep('1/2 Meminta otorisasi kriptografis dari dompet terhubung...');
      const nativeAuth = await tryWalletSignAuthorization(connectedAddress);

      let requestBody: Record<string, unknown>;
      const cleanLabel = storeLabel.trim() || `Kasir ${shortenAddress(connectedAddress, 4)}`;

      if (nativeAuth && nativeAuth.r && nativeAuth.s) {
        requestBody = {
          mode: 'signed',
          label: cleanLabel,
          merchantAddress: connectedAddress,
          ownerAddress: connectedAddress,
          signedAuthorization: {
            contractAddress: merchantAccountImpl,
            chainId: Number(nativeAuth.chainId ?? baseSepolia.id),
            nonce: Number(nativeAuth.nonce ?? 0),
            r: nativeAuth.r,
            s: nativeAuth.s,
            yParity: nativeAuth.yParity !== undefined ? Number(nativeAuth.yParity) : undefined,
            v: nativeAuth.v !== undefined ? Number(nativeAuth.v) : undefined,
          },
        };
      } else {
        await signMessageAsync({
          message: [
            'Kora PayFi - Self-Service EIP-7702 Merchant Onboarding',
            `Nama Gerai: ${cleanLabel}`,
            `Owner Wallet: ${connectedAddress}`,
            `Singleton Implementation: ${merchantAccountImpl}`,
            'Network: Base Sepolia (84532)',
            'Gas Fee: 0 ETH (100% Sponsored by Kora Relayer)',
          ].join('\n'),
        });

        requestBody = {
          mode: 'wallet-linked',
          label: cleanLabel,
          ownerAddress: connectedAddress,
        };
      }

      setProgressStep('2/2 Menyiarkan transaksi delegasi EIP-7702 Type 0x04 di Base Sepolia (0 ETH)...');
      const response = await fetch(`${ENV.relayerApiUrl}/api/merchant/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const payload = (await response.json()) as MerchantOnboardResponse;
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal mengaktifkan delegasi EIP-7702 melalui Relayer.');
      }

      setOnboardResult(payload.data);
      onOnboardSuccess({
        address: payload.data.merchantAddress,
        label: payload.data.label,
        mode: payload.data.mode,
        ownerAddress: payload.data.ownerAddress,
        txHash: payload.data.txHash,
        explorerUrl: payload.data.explorerUrl,
        createdAt: payload.data.timestamp,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Onboarding dompet terhubung dibatalkan atau gagal.';
      if (msg.toLowerCase().includes('user rejected') || msg.toLowerCase().includes('denied')) {
        setErrorMessage('Permintaan tanda tangan dibatalkan di dompet Anda.');
      } else {
        setErrorMessage(msg);
      }
    } finally {
      setActiveFlow(null);
      setProgressStep(null);
    }
  }

  async function handleOnboardInstantBurner() {
    setActiveFlow('burner');
    setErrorMessage(null);
    setOnboardResult(null);
    setProgressStep('Membuat EOA baru & menyiarkan delegasi EIP-7702 Type 0x04 di Base Sepolia (0 ETH)...');

    try {
      const cleanLabel = storeLabel.trim() || `Gerai UMKM #${existingCount + 1}`;
      const response = await fetch(`${ENV.relayerApiUrl}/api/merchant/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'burner',
          label: cleanLabel,
        }),
      });

      const payload = (await response.json()) as MerchantOnboardResponse;
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || 'Gagal membuat & mendelegasikan akun EOA kasir instan.');
      }

      setOnboardResult(payload.data);
      onOnboardSuccess({
        address: payload.data.merchantAddress,
        label: payload.data.label,
        mode: payload.data.mode,
        ownerAddress: payload.data.ownerAddress,
        txHash: payload.data.txHash,
        explorerUrl: payload.data.explorerUrl,
        createdAt: payload.data.timestamp,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Koneksi ke Backend Relayer gagal.';
      setErrorMessage(msg);
    } finally {
      setActiveFlow(null);
      setProgressStep(null);
    }
  }

  async function handleCopyOnboardedAddress() {
    if (!onboardResult) return;
    try {
      await navigator.clipboard.writeText(onboardResult.merchantAddress);
      setCopiedNewAddr(true);
      setTimeout(() => setCopiedNewAddr(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboard-modal-title"
    >
      <div className="w-full max-w-2xl rounded-xl border border-white/[0.1] bg-[#111113] shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
              <span className="font-mono text-[10px] uppercase tracking-widest text-[#10B981]">
                EIP-7702 TYPE 0x04 · SELF-SERVICE ONBOARDING
              </span>
            </div>
            <h2
              id="onboard-modal-title"
              className="mt-1 text-base font-semibold tracking-tight text-[#FAFAFA]"
            >
              Aktifkan Akun EOA Merchant Baru (0 ETH Gas)
            </h2>
          </div>

          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="rounded-md border border-white/[0.08] bg-[#09090B] p-1.5 text-[#71717A] transition-colors hover:border-white/20 hover:text-[#FAFAFA] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6">
          {!onboardResult ? (
            <>
              {/* Store Name Input */}
              <div className="mb-5">
                <label
                  htmlFor="merchant-store-label"
                  className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-[#A1A1AA]"
                >
                  Nama Gerai / Identitas Kasir
                </label>
                <input
                  id="merchant-store-label"
                  type="text"
                  maxLength={48}
                  disabled={isBusy}
                  value={storeLabel}
                  onChange={(e) => setStoreLabel(e.target.value)}
                  placeholder="Contoh: Kopi Roastery Ubud"
                  className="w-full rounded-lg border border-white/[0.1] bg-[#09090B] px-3.5 py-2.5 text-sm text-[#FAFAFA] outline-none transition-colors placeholder:text-[#52525B] focus:border-[#10B981] disabled:opacity-50"
                />
              </div>

              {/* 2 Instant Onboarding Options */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {/* Option A: Connected Browser Wallet */}
                <div className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#09090B] p-4 transition-colors hover:border-white/[0.16]">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.1] bg-[#18181B] text-[#FAFAFA]">
                        <Wallet className="h-4 w-4" />
                      </div>
                      <span className="rounded border border-white/[0.08] bg-[#111113] px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[#A1A1AA]">
                        Self-Custody
                      </span>
                    </div>

                    <h3 className="mt-3.5 text-sm font-semibold text-[#FAFAFA]">
                      Gunakan Dompet Terhubung
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#A1A1AA]">
                      Otorisasi melalui MetaMask atau Coinbase Wallet. Kepemilikan brankas terikat ke dompet Anda dengan gas 100% disponsori Relayer.
                    </p>

                    {isConnected && connectedAddress && (
                      <div className="mt-3 flex items-center gap-2 rounded-md border border-white/[0.06] bg-[#111113] px-2.5 py-1.5 font-mono text-[11px] text-[#E4E4E7]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                        <span>Dompet: {shortenAddress(connectedAddress, 5)}</span>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 pt-2">
                    {!isConnected ? (
                      <button
                        type="button"
                        disabled={isBusy || isConnecting || connectors.length === 0}
                        onClick={() => connect({ connector: connectors[0] })}
                        className="flex w-full items-center justify-center gap-2 rounded-lg border border-white/[0.14] bg-[#18181B] px-3.5 py-2.5 text-xs font-semibold text-[#FAFAFA] transition-colors hover:border-white/30 hover:bg-[#27272A] disabled:opacity-50"
                      >
                        <Wallet className="h-3.5 w-3.5" />
                        <span>{isConnecting ? 'Menghubungkan...' : 'Hubungkan MetaMask / Wallet'}</span>
                      </button>
                    ) : wrongNetwork ? (
                      <button
                        type="button"
                        disabled={isBusy || isSwitchingChain}
                        onClick={() => void switchChainAsync({ chainId: baseSepolia.id })}
                        className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-3.5 py-2.5 text-xs font-semibold text-[#F59E0B] transition-colors hover:bg-[#F59E0B]/25 disabled:opacity-50"
                      >
                        <span>{isSwitchingChain ? 'Memindahkan...' : 'Pindah ke Base Sepolia'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleOnboardWithConnectedWallet()}
                        className="flex w-full items-center justify-center gap-2 rounded-lg border border-white/[0.16] bg-[#FAFAFA] px-3.5 py-2.5 text-xs font-semibold text-[#09090B] transition-colors hover:bg-zinc-200 disabled:opacity-50"
                      >
                        {activeFlow === 'wallet' ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Memproses Delegasi...</span>
                          </>
                        ) : (
                          <>
                            <span>Aktifkan dengan Dompet Ini</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Option B: 1-Click Instant Burner Cashier EOA */}
                <div className="flex flex-col justify-between rounded-xl border border-[#10B981]/30 bg-[#09090B] p-4 transition-colors hover:border-[#10B981]/50">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]">
                        <Zap className="h-4 w-4" />
                      </div>
                      <span className="inline-flex items-center gap-1 rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[#10B981]">
                        <Sparkles className="h-2.5 w-2.5" />
                        1-Klik · 0 ETH
                      </span>
                    </div>

                    <h3 className="mt-3.5 text-sm font-semibold text-[#FAFAFA]">
                      Buat Akun EOA Kasir Instan
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#A1A1AA]">
                      Tanpa perlu ekstensi dompet atau saldo ETH. Langsung mencetak EOA baru dan menyiarkan delegasi EIP-7702 Type 0x04 on-chain.
                    </p>

                    <div className="mt-3 rounded-md border border-white/[0.06] bg-[#111113] px-2.5 py-1.5 font-mono text-[10px] text-[#71717A]">
                      ERC-7201 Isolated · Auto-Split &amp; USDC Ready
                    </div>
                  </div>

                  <div className="mt-4 pt-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleOnboardInstantBurner()}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#10B981] px-3.5 py-2.5 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#34D399] disabled:opacity-50"
                    >
                      {activeFlow === 'burner' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Mendelegasikan EOA...</span>
                        </>
                      ) : (
                        <>
                          <span>Buat &amp; Aktifkan EOA Instan</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Live Progress & Error Feedback */}
              {progressStep && (
                <div className="mt-4 flex items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#09090B] px-3.5 py-2.5 font-mono text-xs text-[#A1A1AA]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#10B981]" />
                  <span>{progressStep}</span>
                </div>
              )}

              {errorMessage && (
                <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>{errorMessage}</span>
                </div>
              )}
            </>
          ) : (
            /* Success Confirmation View */
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-xl border border-[#10B981]/30 bg-[#10B981]/10 p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#10B981]" />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-[#FAFAFA]">
                      Merchant EOA Aktif &amp; Terdelegasi di Base Sepolia
                    </h3>
                    <span className="rounded border border-[#10B981]/40 bg-[#09090B] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#10B981]">
                      isDelegated: true
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[#D4D4D8]">
                    Seluruh tab terminal (<span className="font-medium text-[#FAFAFA]">Kasir QRIS</span>,{' '}
                    <span className="font-medium text-[#FAFAFA]">Brankas Treasury</span>, dan{' '}
                    <span className="font-medium text-[#FAFAFA]">Modal Kerja</span>) kini otomatis terarah ke EOA baru ini.
                  </p>
                </div>
              </div>

              <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#09090B] px-4 py-1 font-mono text-xs">
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#71717A]">NAMA GERAI</span>
                  <span className="font-sans font-semibold text-[#FAFAFA]">{onboardResult.label}</span>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <span className="text-[#71717A]">ALAMAT EOA KASIR</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyOnboardedAddress()}
                    className="inline-flex items-center gap-1.5 text-[#FAFAFA] hover:text-[#10B981]"
                  >
                    <span>{shortenAddress(onboardResult.merchantAddress, 8)}</span>
                    {copiedNewAddr ? (
                      <Check className="h-3.5 w-3.5 text-[#10B981]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-[#71717A]" />
                    )}
                  </button>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#71717A]">OWNER BRANKAS</span>
                  <span className="text-[#E4E4E7]">{shortenAddress(onboardResult.ownerAddress, 6)}</span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#71717A]">BYTECODE DESIGNATOR</span>
                  <span className="text-[#10B981]">
                    {shortenAddress(onboardResult.delegationDesignator, 8)}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                {onboardResult.explorerUrl ? (
                  <a
                    href={onboardResult.explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 font-mono text-xs text-[#10B981] hover:underline"
                  >
                    <span>Lihat Transaksi Type 0x04 di BaseScan</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                ) : (
                  <span />
                )}

                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#FAFAFA] px-4 py-2.5 text-xs font-semibold text-[#09090B] transition-colors hover:bg-zinc-200"
                >
                  <span>Buka Terminal Kasir</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
