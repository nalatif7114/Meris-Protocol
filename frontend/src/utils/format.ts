import { formatUnits } from 'viem';

const idrFormatter = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const idrIntegerFormatter = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

export function formatIDR(value: number | string, allowDecimals = true): string {
  const num = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(num)) return 'Rp 0';
  return `Rp ${(allowDecimals ? idrFormatter : idrIntegerFormatter).format(num)}`;
}

const usdcFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

export function formatUSDC(value: number | string): string {
  const num = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(num)) return '$0.00 USDC';
  return `$${usdcFormatter.format(num)} USDC`;
}

export function formatWeiToIDR(wei: bigint | undefined, allowDecimals = true): string {
  if (wei === undefined) return 'Rp 0';
  return formatIDR(Number(formatUnits(wei, 18)), allowDecimals);
}

export function shortenAddress(address: string, chars = 4): string {
  if (!address || address.length < 10) return address;
  return `${address.slice(0, 2 + chars)}...${address.slice(-chars)}`;
}

export function formatCountdown(unlockTimestampSec: bigint | number | undefined, nowMs: number): {
  label: string;
  unlockDateFormatted: string;
  isUnlocked: boolean;
} {
  if (!unlockTimestampSec || Number(unlockTimestampSec) === 0) {
    return {
      label: 'Belum ada siklus aktif',
      unlockDateFormatted: '-',
      isUnlocked: false,
    };
  }

  const unlockMs = Number(unlockTimestampSec) * 1000;
  const unlockDateFormatted = new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(unlockMs));

  const diffSec = Math.floor((unlockMs - nowMs) / 1000);
  if (diffSec <= 0) {
    return {
      label: 'Siap Dicairkan (SPT)',
      unlockDateFormatted,
      isUnlocked: true,
    };
  }

  const days = Math.floor(diffSec / 86_400);
  const hours = Math.floor((diffSec % 86_400) / 3_600);
  const minutes = Math.floor((diffSec % 3_600) / 60);
  const seconds = diffSec % 60;

  return {
    label: `${days}h ${String(hours).padStart(2, '0')}j ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}d`,
    unlockDateFormatted,
    isUnlocked: false,
  };
}

/**
 * Membangun payload QRIS dinamis bergaya EMVCo untuk ditampilkan pada terminal kasir
 * (mendukung tagihan domestik IDRX maupun tagihan lintas mata uang USDC Tourist Pay).
 */
export function buildDynamicQrisPayload(
  merchantAddress: string,
  amountIDR: number,
  invoiceId: string,
  currency: 'IDRX' | 'USDC' = 'IDRX',
  amountUSDC?: number
): string {
  const isUsdc = currency === 'USDC';
  const amountField = isUsdc
    ? Number.isFinite(amountUSDC) && (amountUSDC ?? 0) > 0
      ? Number(amountUSDC).toFixed(2)
      : '0.00'
    : String(Math.max(0, Math.floor(amountIDR)));
  const isoCurrency = isUsdc ? '840' : '360'; // 840 = USD (USDC Cross-Border), 360 = IDR (IDRX)

  return [
    '000201010212', // EMVCo Dynamic QRIS Header
    '26580014ID.CO.KORAPAYFI.WWW',
    `0118${merchantAddress.slice(0, 18).toUpperCase()}`,
    `520458125303${isoCurrency}`,
    `54${amountField.length.toString().padStart(2, '0')}${amountField}`,
    '5802ID5914KORA-UMKM-POS6007JAKARTA',
    `62${(invoiceId.length + 4).toString().padStart(2, '0')}05${invoiceId.length.toString().padStart(2, '0')}${invoiceId}`,
    '6304KORA',
  ].join('');
}
