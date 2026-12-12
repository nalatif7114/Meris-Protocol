# Meris Protocol (Kora-PayFi)

**Meris Protocol (Kora-PayFi)** adalah infrastruktur PayFi non-kustodial dan *gasless* untuk UMKM berbasis delegasi EOA **EIP-7702 Type `0x04`** di jaringan **Base Sepolia (Chain ID `84532`)**.

---

## Arsitektur Fitur Utama (Stage 1–7)

- **Atomic 3-Way Treasury Split**  
  Membagi *settlement* QRIS secara atomik ke tiga alokasi:
  - `20,0%` saldo operasional (OpEx) cair
  - `79,5%` tabungan berbunga berbasis vault ERC-4626 (`sIDRX`)
  - `0,5%` escrow pajak PPh Final PP 55/2022 yang terkunci selama 30 hari
- **Dynamic OpEx Auto-Sweep & Cash-Flow Credit Line**  
  Batas saldo operasional (`opexCapIDR`) yang otomatis menyapu kelebihan dana ke vault *yield*, dilengkapi skor kredit on-chain deterministik (`0–1000`) serta pemotongan cicilan pinjaman otomatis `15%` per transaksi masuk.
- **Multi-Merchant 1-Click Onboarding & Cross-Currency Settlement (`USDC -> IDRX`)**  
  Aktivasi EOA *merchant* baru secara *gasless* (`0 ETH`) dan router likuiditas atomik `KoraSwapRouter` dengan proteksi *slippage guard* serta dukungan EIP-2612 `permit`.
- **Institutional POS Terminal**  
  Generator EMVCo QRIS dinamis, pemilih mata uang pembayaran (`IDRX`/`USDC`), dan ekspor laporan pajak PPh Final `0,5%` dalam format `CSV`.

---

## Alamat Kontrak Ter-deploy (Base Sepolia `84532`)

| Kontrak | Alamat |
| :--- | :--- |
| `MerchantAccount7702` | `0x698fD5327708E106583Aef141f5781bB4C3e5445` |
| `MerchantCreditLine` | `0x40Ad77D8bB8153c742d49EFBDB7c1c587d7FD45E` |
| `MockUSDC` | `0x2A92e81C723b33b35c3172542E1a18499C377ADF` |
| `KoraSwapRouter` | `0x98149017645d565d05A6CFC45C39Bae3df753C90` |

---

## Cara Menjalankan Secara Lokal

### 1. Relayer (`port 4000`)
```bash
npm --prefix relayer run dev
```

### 2. Frontend (`port 5173`)
```bash
npm --prefix frontend run dev
```

### 3. Pengujian Smart Contract
```bash
forge test -vvv
```
