# Meris Protocol (Kora-PayFi)

> **Programmable QRIS-to-Stablecoin Settlement, Gasless On-Chain Treasury & Automated UMKM Tax Escrow powered by EIP-7702, ERC-7201, and ERC-4626 on Base Sepolia.**

[![Solidity](https://img.shields.io/badge/Solidity-0.8.28-363636?logo=solidity)](https://soliditylang.org/)
[![EVM](https://img.shields.io/badge/EVM-Prague%20(EIP--7702)-627EEA?logo=ethereum)](https://eips.ethereum.org/EIPS/eip-7702)
[![Network](https://img.shields.io/badge/Base%20Sepolia-Chain%2084532-0052FF)](https://sepolia.basescan.org/)
[![OpenZeppelin](https://img.shields.io/badge/OpenZeppelin-v5.x-4E5EE4)](https://docs.openzeppelin.com/contracts/5.x/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

**Meris Protocol** (*Kora-PayFi*) is a non-custodial PayFi and programmable on-chain banking stack built for Indonesian Micro, Small, and Medium Enterprises (**MSMEs / UMKM**). Leveraging post-Pectra **EIP-7702 EOA code delegation**, Meris upgrades any merchant's standard Externally Owned Account (EOA) into an automated treasury account—eliminating wallet migration friction and requiring **0 ETH** on the merchant's wallet for QRIS settlement, automated fund splitting, and operational spending.

---

## Problem & PayFi Solution

Millions of Indonesian UMKM merchants accept digital payments via **QRIS**, yet face three persistent treasury failures:
1. **Cash-Flow Commingling:** Daily working capital, net profits, and tax obligations land in a single flat balance, leading to accidental overspending.
2. **Idle Treasury Capital:** Retained business profits sit unproductive between settlement cycles instead of accruing yield.
3. **Monthly Tax Compliance Friction (PP 55/2022):** Under Indonesia's **PPh Final UMKM (0.5% of gross revenue)** regime, merchants must manually track and set aside monthly tax reserves for SPT filing.

**Meris Protocol** enforces disciplined financial hygiene at the smart contract layer. Every time an incoming **IDRX** (Indonesian Rupiah stablecoin) QRIS settlement arrives at a merchant's EOA, a gas-sponsoring **EIP-7702 Relayer** atomically splits the funds into three purpose-built pockets in **one single transaction**:

| Treasury Pocket | Allocation | Basis Points | Destination | Financial Purpose |
| :--- | :---: | :---: | :--- | :--- |
| **Operational Liquidity** | **20.0%** | `2,000 bps` | Merchant EOA (`MockIDRX`) | Liquid working capital spendable gaslessly via EIP-2612 Permit |
| **Yield-Bearing Savings** | **79.5%** | `7,950 bps` | `IDRXSavingsVault` (**ERC-4626**) | Auto-compounding `sIDRX` shares backed by treasury yield |
| **UMKM Tax Escrow** | **0.5%** | `50 bps` | `TaxEscrowVault` | 30-day rolling time-locked reserve for monthly SPT PPh Final filing |

---

## System Architecture

### End-to-End Execution Flow (Mermaid)

```mermaid
flowchart TD
    A["Customer Pays Dynamic QRIS<br/>(Frontend POS Terminal)"] -->|"POST /api/qris/simulate-payment"| B["Gasless Relayer Service<br/>(Node.js + Express + Viem)"]
    B -->|"1. simulateQRISSettlement()"| C["MockIDRX (ERC-20 + EIP-2612)<br/>18 Decimals"]
    C -->|"Mints IDRX to EOA"| D["Merchant EOA (0 ETH)<br/>Code: 0xef0100 || MerchantAccount7702"]
    B -->|"2. EIP-7702 Type 0x04 Tx<br/>signAuthorization + executeAutoSplit()"| D

    subgraph S["ERC-7201 Namespaced Storage (Slot 0xed08...9700)"]
        D
    end

    D -->|"20.0% (2000 bps)<br/>Retained Liquid"| E["Operational Balance<br/>Gasless Spend via EIP-2612 Permit"]
    D -->|"79.5% (7950 bps)<br/>ERC-4626 deposit()"| F["IDRXSavingsVault (sIDRX)<br/>_decimalsOffset() = 3 + distributeYield()"]
    D -->|"0.5% (50 bps)<br/>accrueTax()"| G["TaxEscrowVault<br/>Rolling 30-Day TaxCycle Time-Lock"]

    F -->|"sIDRX Shares Minted"| D
    G -->|"Unlocks >= 30 Days<br/>settleTax()"| H["Merchant / Designated SPT Wallet"]
```

### Protocol Mechanics Summary (ASCII)

```text
  [QRIS POS Frontend] ──(1) POST /api/qris/simulate-payment──► [Viem EIP-7702 Relayer]
         │                                                           │   (Sponsors 100% Gas)
         │ (Live Wagmi Multicall & Event Logs)                       ├──(2) Mint MockIDRX
         ▼                                                           └──(3) Type 0x04 EIP-7702 Tx
  [Base Sepolia (84532)] ◄───────────────────────────────────────────────────┐
         │                                                                   ▼
         │   ┌───────────────────────────────────────────────────────────────────────┐
         │   │  Merchant EOA (Delegation Designator: 0xef0100 + MerchantAccount7702) │
         │   │  • Zero Root Storage Pollution (ERC-7201 Slot: 0xed081287...56ce9700) │
         │   │  • Stateless Reentrancy Guard (EIP-1153 TSTORE/TLOAD)                 │
         │   │  • Session Key (authorizedRelayer) -> ONLY executeAutoSplit()         │
         │   │  • Owner Exclusive (onlyOwner)     -> withdrawOperational/ownership   │
         │   └───────────────┬──────────────────────┬────────────────────┬───────────┘
         │                   │ 20.0%                │ 79.5%              │ 0.5%
         │                   ▼                      ▼                    ▼
         │          Liquid EOA IDRX       IDRXSavingsVault        TaxEscrowVault
         │       (Gasless EIP-2612)     (ERC-4626 sIDRX Yield)   (30-Day SPT Lock)
```

---

## Deployed Contracts — Base Sepolia (Chain ID `84532`)

All core protocol contracts are live on **Base Sepolia** (source of truth: [`broadcast/DeployBaseSepolia.s.sol/84532/run-latest.json`](./broadcast/DeployBaseSepolia.s.sol/84532/run-latest.json)):

| Contract | Role | Base Sepolia Address | BaseScan Explorer |
| :--- | :--- | :--- | :--- |
| **`MockIDRX`** | 18-decimal Rupiah stablecoin (`ERC20`, `ERC20Burnable`, `ERC20Permit`) | `0xDB42d9b0e3F17e14D7a39945FE672FC7E1c6Bdad` | [View Contract](https://sepolia.basescan.org/address/0xDB42d9b0e3F17e14D7a39945FE672FC7E1c6Bdad) |
| **`TaxEscrowVault`** | 0.5% PPh Final UMKM escrow with anti-griefing 30-day rolling `TaxCycle` | `0x27789A2f6eC79dd69E3c8D53C2466E14BFfdCC93` | [View Contract](https://sepolia.basescan.org/address/0x27789A2f6eC79dd69E3c8D53C2466E14BFfdCC93) |
| **`IDRXSavingsVault`** | ERC-4626 tokenized yield vault (`sIDRX`) with `_decimalsOffset() = 3` | `0xB6C43d664560206011Eaaddf49d351Fd49e6A0dA` | [View Contract](https://sepolia.basescan.org/address/0xB6C43d664560206011Eaaddf49d351Fd49e6A0dA) |
| **`MerchantAccount7702`** | EIP-7702 singleton delegate with ERC-7201 storage & Session Key guard | `0x527336E72F31840Af45ab3bddfD7d3958Bf5758F` | [View Contract](https://sepolia.basescan.org/address/0x527336E72F31840Af45ab3bddfD7d3958Bf5758F) |
| **Protocol Admin / Strategist** | Initial `DEFAULT_ADMIN_ROLE` & `STRATEGIST_ROLE` deployer address | `0x86B6346984F6f9380A94BC0D2C006044649f2077` | [View Address](https://sepolia.basescan.org/address/0x86B6346984F6f9380A94BC0D2C006044649f2077) |

- **ERC-7201 Storage Namespace:** `kora.payfi.storage.MerchantAccount7702`
- **Verified Storage Slot:** `0xed0812872645e01d391aa6fbcdfef7861fc3becde81892489a6722f356ce9700`

---

## Security & Audit Engineering Highlights

- **Zero Root-Slot Storage Collisions (ERC-7201 + EIP-1153):** Because EIP-7702 EOAs can re-delegate across wallet implementations over time, `MerchantAccount7702` writes **zero variables to slots `0..N`**. All persistent state lives in its ERC-7201 namespace, reentrancy protection uses OpenZeppelin v5 `ReentrancyGuardTransient` (`TSTORE`/`TLOAD`), and EIP-712 domain separators are computed statelessly.
- **Strict Session Key Least-Privilege Separation:** The `authorizedRelayer` role is strictly scoped to `executeAutoSplit(uint256)` (interacting solely with immutable protocol vaults). Attempts by the relayer to call `withdrawOperational`, `withdrawNativeETH`, `transferOwnership`, or `setAuthorizedRelayer` deterministically revert with `UnauthorizedNotOwner`.
- **Non-Custodial Gasless Operational Spend (EIP-2612 Permit):** Spending the 20% operational pocket without ETH does **not** relax `onlyOwner` on `MerchantAccount7702`. Instead, the merchant signs an exact-value EIP-2612 `Permit` on `MockIDRX`, which the relayer sponsors via `permit()` + `transferFrom()`.
- **Anti Lock-Reset DoS in `TaxEscrowVault`:** Rather than overwriting a single global `unlockTimestamp` on every daily QRIS sale (which would cause perpetual lock-reset DoS), tax deposits accrue into discrete 30-day `TaxCycle` cohorts.
- **ERC-4626 Inflation Attack Mitigation & Non-Custodial Pause:** `MockIDRX` uses `18` decimals and `IDRXSavingsVault` overrides `_decimalsOffset() = 3` (virtual shares) to eliminate first-depositor donation attacks with 0-wei rounding loss. Emergency `pause()` halts new deposits while keeping `withdraw`/`redeem` open.
- **EIP-7702 EOA Compatibility:** Implements `receive() external payable` and `ERC721`/`ERC1155` receiver hooks so delegated merchant EOAs never revert on incoming native ETH or KYB NFTs/SBTs.

---

## Repository Structure

```text
meris-protocol/
├── src/                        # Solidity 0.8.28 smart contracts (EVM: prague)
│   ├── MockIDRX.sol
│   ├── TaxEscrowVault.sol
│   ├── IDRXSavingsVault.sol
│   └── MerchantAccount7702.sol
├── test/
│   └── EIP7702MerchantSplit.t.sol   # Unit, EIP-7702 cheatcodes, security & fuzz tests
├── script/
│   └── DeployBaseSepolia.s.sol      # Orchestrated Base Sepolia deployment script
├── relayer/                    # Node.js + Express + TypeScript + Viem EIP-7702 Relayer
│   └── src/
│       ├── index.ts            # REST API endpoints
│       ├── eip7702Service.ts   # EIP-7702 AutoSplit, Yield Simulator & EIP-2612 Spend
│       ├── abis.ts
│       └── config.ts
├── frontend/                   # React + Vite + Tailwind CSS + Wagmi + Viem Dashboard
│   └── src/
│       ├── App.tsx
│       ├── components/
│       │   ├── QrisCashierTab.tsx    # Tab 1: Dynamic QRIS POS Simulator
│       │   └── VaultDashboardTab.tsx # Tab 2: Live 3-Pocket Treasury + Interactive Modals
│       └── config/
└── foundry.toml
```

---

## Relayer REST API Reference (`/relayer`)

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/health` | `GET` | Returns Base Sepolia RPC status, relayer ETH gas balance, demo merchant address, and active contract addresses |
| `/api/qris/transactions?merchant=0x...` | `GET` | Returns recent auto-split transactions processed by the relayer |
| `/api/qris/simulate-payment` | `POST` | `{ merchantAddress, amountIDR }` — Mints `MockIDRX` and executes gasless EIP-7702 `executeAutoSplit` (`0.5% / 20% / 79.5%`) |
| `/api/vault/simulate-yield` | `POST` | `{ yieldAmountIDR? }` (default `5000`) — Injects on-chain yield into `IDRXSavingsVault` (`distributeYield` / direct vault mint) so `sIDRX` share value rises live |
| `/api/merchant/withdraw-operational` | `POST` | `{ merchantAddress, toAddress, amountIDR }` — Sponsors gasless transfer of liquid operational `MockIDRX` via EIP-2612 Permit |

---

## Local Installation & Quickstart

### Prerequisites
- [Foundry](https://book.getfoundry.sh/getting-started/installation) (latest build supporting `solc 0.8.28` and `evm_version = "prague"`)
- [Node.js](https://nodejs.org/) `v20+` and `npm`
- Base Sepolia testnet ETH on the **Relayer** wallet (Merchant EOA requires **0 ETH**)

### 1. Clone & Run Smart Contract Test Suite (Foundry)

```bash
git clone https://github.com/nalatif7114/meris-protocol.git
cd meris-protocol

# Install Foundry dependencies (forge-std & OpenZeppelin Contracts v5.x)
forge install

# Run full unit, EIP-7702 delegation, security access-control, and 1,000-run fuzz tests
forge test -vvv
```

### 2. Configure & Start the Backend Relayer (`/relayer`)

```bash
cd relayer
cp .env.example .env
# Edit .env: set RELAYER_PRIVATE_KEY (funded with Base Sepolia ETH),
# optional DEMO_MERCHANT_PRIVATE_KEY (0 ETH allowed), and deployed contract addresses.

npm install
npm run typecheck
npm run dev
# Relayer listening on http://localhost:4000
```

### 3. Configure & Start the Frontend Dashboard (`/frontend`)

Open a second terminal:

```bash
cd frontend
cp .env.example .env
# Edit .env: set the deployed Base Sepolia contract addresses and VITE_DEMO_MERCHANT_ADDRESS.

npm install
npm run typecheck
npm run dev
# Dashboard available at http://localhost:5173
```

### 4. Interactive Demo Walkthrough
1. **Tab 1 — Kasir QRIS Simulator:** Enter a Rupiah amount (e.g., `Rp 150.000`), inspect the dynamic EMVCo QR code, and click **"Simulasikan Pelanggan Bayar"**. The Relayer mints `MockIDRX` and broadcasts a gasless **EIP-7702 (`type: 0x04`)** transaction on Base Sepolia.
2. **Tab 2 — Brankas Keuangan UMKM (Real-Time):**
   - **Operational (20%):** Click **"Kirim Operasional (Gasless)"** to pay any supplier address with Rp 0 gas via EIP-2612 Permit.
   - **Yield Savings (79.5%):** Click **"Simulasikan Distribusi Yield (+Rp 5.000)"** to inject real on-chain yield into `IDRXSavingsVault` and watch realized yield & redeemable `sIDRX` assets update live, or click **"Tarik Tabungan"** to execute ERC-4626 `redeem`/`withdraw`.
   - **Tax Escrow (0.5%):** Inspect the active `TaxCycle`, live 30-day SPT countdown, and **"Setor / Klaim SPT"** lock/settlement status.

---

## License

Licensed under the [MIT License](./LICENSE).
