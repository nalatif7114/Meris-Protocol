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
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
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

      setProgressStep('Meminta tanda tangan otorisasi dari dompet terhubung...');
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
            'Kora PayFi - Pendaftaran Akun Kasir EIP-7702',
            `Nama Gerai: ${cleanLabel}`,
            `Dompet Pemilik: ${connectedAddress}`,
            `Implementasi Kontrak: ${merchantAccountImpl}`,
            'Jaringan: Base Sepolia (84532)',
            'Biaya Gas: 0 ETH (Disponsori Relayer)',
          ].join('\n'),
        });

        requestBody = {
          mode: 'wallet-linked',
          label: cleanLabel,
          ownerAddress: connectedAddress,
        };
      }

      setProgressStep('Menyiarkan delegasi EIP-7702 Type 0x04 di Base Sepolia...');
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
      const msg = err instanceof Error ? err.message : 'Pendaftaran dompet dibatalkan atau gagal.';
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
    setProgressStep('Membuat EOA kasir baru dan menyiarkan delegasi Type 0x04 di Base Sepolia...');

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
        throw new Error(payload.error || 'Gagal membuat akun EOA kasir instan.');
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboard-modal-title"
      onClick={() => !isBusy && onClose()}
    >
      <div
        className="kora-panel w-full max-w-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--line)] px-6 py-5 sm:px-8">
          <div>
            <p className="t-label">Delegasi EIP-7702 Type 0x04 · 0 ETH biaya gas</p>
            <h2 id="onboard-modal-title" className="t-h3 mt-1">
              Aktifkan akun EOA merchant baru
            </h2>
          </div>

          <button
            type="button"
            aria-label="Tutup jendela pendaftaran"
            disabled={isBusy}
            onClick={onClose}
            className="kora-btn kora-btn--secondary !px-0 w-[44px]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 sm:p-8">
          {!onboardResult ? (
            <>
              {/* Store Name Input */}
              <div className="mb-8">
                <label htmlFor="merchant-store-label" className="kora-field-label">
                  Nama gerai atau kasir
                </label>
                <input
                  id="merchant-store-label"
                  type="text"
                  maxLength={48}
                  disabled={isBusy}
                  value={storeLabel}
                  onChange={(e) => setStoreLabel(e.target.value)}
                  placeholder="Contoh: Kopi Roastery Ubud"
                  className="kora-input"
                />
              </div>

              {/* Two Clean Divided Columns (Zero Nested Card-Inside-Card!) */}
              <div className="grid grid-cols-1 gap-8 border-t border-[var(--line)] pt-8 sm:grid-cols-2 sm:gap-0 sm:divide-x sm:divide-[var(--line)]">
                {/* Option A: Connected Browser Wallet */}
                <div className="flex flex-col justify-between sm:pr-8">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <Wallet className="h-5 w-5 text-[var(--ink)]" />
                      <span className="t-label">Kepemilikan dompet</span>
                    </div>

                    <h3 className="t-card-title mt-4">Gunakan dompet terhubung</h3>
                    <p className="mt-2 text-[16px] leading-[1.6] text-[var(--c-text)]">
                      Tanda tangani otorisasi dari MetaMask atau Coinbase Wallet. Hak tarik brankas
                      terikat langsung ke dompet Anda.
                    </p>

                    {isConnected && connectedAddress && (
                      <p className="mt-3 font-mono text-[13px] tabular-nums text-[var(--muted)]">
                        Terhubung: {shortenAddress(connectedAddress, 5)}
                      </p>
                    )}
                  </div>

                  <div className="mt-6">
                    {!isConnected ? (
                      <button
                        type="button"
                        disabled={isBusy || isConnecting || connectors.length === 0}
                        onClick={() => connect({ connector: connectors[0] })}
                        className="kora-btn kora-btn--secondary w-full"
                      >
                        <span>{isConnecting ? 'Menghubungkan...' : 'Hubungkan dompet'}</span>
                      </button>
                    ) : wrongNetwork ? (
                      <button
                        type="button"
                        disabled={isBusy || isSwitchingChain}
                        onClick={() => void switchChainAsync({ chainId: baseSepolia.id })}
                        className="kora-btn kora-btn--secondary w-full text-[#E5A024]"
                      >
                        <span>
                          {isSwitchingChain ? 'Memindahkan...' : 'Pindah ke Base Sepolia'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleOnboardWithConnectedWallet()}
                        className="kora-btn kora-btn--ink w-full"
                      >
                        {activeFlow === 'wallet' ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            <span>Memproses delegasi...</span>
                          </>
                        ) : (
                          <>
                            <span>Aktifkan dengan dompet ini</span>
                            <DrawnArrow />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Option B: 1-Click Instant Burner Cashier EOA */}
                <div className="flex flex-col justify-between border-t border-[var(--line)] pt-8 sm:border-t-0 sm:pl-8 sm:pt-0">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <Zap className="h-5 w-5 text-[var(--action)]" />
                      <span className="t-label text-[var(--action)]">Satu klik · 0 ETH</span>
                    </div>

                    <h3 className="t-card-title mt-4">Buat akun EOA kasir instan</h3>
                    <p className="mt-2 text-[16px] leading-[1.6] text-[var(--c-text)]">
                      Cetak kunci EOA baru dan aktifkan delegasi kontrak di Base Sepolia tanpa
                      ekstensi dompet maupun saldo ETH.
                    </p>
                  </div>

                  <div className="mt-6">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleOnboardInstantBurner()}
                      className="kora-btn kora-btn--primary w-full"
                    >
                      {activeFlow === 'burner' ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Mendelegasikan EOA...</span>
                        </>
                      ) : (
                        <>
                          <span>Buat akun kasir instan</span>
                          <DrawnArrow />
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Live Status & Error Line */}
              {progressStep && (
                <p
                  role="status"
                  className="mt-6 flex items-center gap-2.5 border-t border-[var(--line)] pt-4 text-[14px] text-[var(--c-text)]"
                >
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--action)]" />
                  <span>{progressStep}</span>
                </p>
              )}

              {errorMessage && (
                <p
                  role="alert"
                  className="mt-6 flex items-start gap-2.5 border-t border-rose-500/30 pt-4 text-[14px] text-rose-300"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <span>{errorMessage}</span>
                </p>
              )}
            </>
          ) : (
            /* Clean Ruled Confirmation View */
            <div>
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-1 h-5 w-5 shrink-0 text-[var(--action)]" />
                <div>
                  <h3 className="t-card-title">Akun EOA kasir aktif di Base Sepolia</h3>
                  <p className="mt-1 text-[16px] text-[var(--c-text)]">
                    Seluruh tampilan kasir, brankas, dan modal kerja sudah diarahkan ke akun ini.
                  </p>
                </div>
              </div>

              <dl className="kora-rows mt-6 border-t border-[var(--line)]">
                <div className="flex items-center justify-between py-3.5">
                  <dt className="t-label">Nama gerai</dt>
                  <dd className="text-[16px] font-medium text-[var(--ink)]">
                    {onboardResult.label}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 py-3.5">
                  <dt className="t-label">Alamat EOA kasir</dt>
                  <dd>
                    <button
                      type="button"
                      onClick={() => void handleCopyOnboardedAddress()}
                      className="inline-flex min-h-[36px] items-center gap-2 font-mono text-[14px] tabular-nums text-[var(--ink)] hover:text-[var(--action)]"
                    >
                      <span>{shortenAddress(onboardResult.merchantAddress, 8)}</span>
                      {copiedNewAddr ? (
                        <Check className="h-4 w-4 text-[var(--action)]" />
                      ) : (
                        <Copy className="h-4 w-4 text-[var(--muted)]" />
                      )}
                    </button>
                  </dd>
                </div>
                <div className="flex items-center justify-between py-3.5">
                  <dt className="t-label">Pemilik otoritatif</dt>
                  <dd className="font-mono text-[14px] tabular-nums text-[var(--c-text)]">
                    {shortenAddress(onboardResult.ownerAddress, 6)}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-3.5">
                  <dt className="t-label">Bytecode delegasi</dt>
                  <dd className="font-mono text-[14px] tabular-nums text-[var(--action)]">
                    {shortenAddress(onboardResult.delegationDesignator, 8)}
                  </dd>
                </div>
              </dl>

              <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
                {onboardResult.explorerUrl ? (
                  <a
                    href={onboardResult.explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="kora-link"
                  >
                    <span>Lihat transaksi Type 0x04 di BaseScan</span>
                    <ExternalLink className="h-4 w-4" />
                  </a>
                ) : (
                  <span />
                )}

                <button type="button" onClick={onClose} className="kora-btn kora-btn--primary">
                  <span>Mulai terima pembayaran</span>
                  <DrawnArrow />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
