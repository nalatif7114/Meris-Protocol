<p align="center">
  <img src="./assets/kora-banner.svg" alt="Kora-PayFi Protocol Banner" width="100%" />
</p>

# Kora-PayFi (`meris-protocol`)

**Programmable QRIS-to-IDRX settlement, EIP-7702 gasless merchant treasury routing, ERC-4626 yield generation, and 30-day PPh Final UMKM tax escrow on Base Sepolia.**

`Solidity 0.8.28` · `EVM Prague (EIP-7702 / EIP-1153)` · `OpenZeppelin v5.x` · `Base Sepolia (Chain ID 84532)`

---

## Specification Overview

Indonesian Micro, Small, and Medium Enterprises (UMKM) accepting QRIS payments routinely commingle operational liquidity, retained earnings, and statutory monthly tax liabilities (**PPh Final UMKM 0.5%** under **PP 55/2022**) inside a single flat balance.

**Kora-PayFi** enforces deterministic treasury segregation directly on a merchant's Externally Owned Account (EOA) using post-Pectra **EIP-7702 code delegation** (`0xef0100 || implementation`). Merchants retain their existing EOA keypair, require **0 ETH** for settlement or operational spending, and receive atomic 3-way fund routing on every incoming `IDRX` payment:

| Pocket | Allocation | Basis Points | Settlement Target | Mechanism |
| :--- | :---: | :---: | :--- | :--- |
| **Operational Liquidity** | `20.0%` | `2000` | Merchant EOA (`MockIDRX`) | Retained liquid in EOA; spendable gaslessly via EIP-2612 `permit` |
| **Yield-Bearing Savings** | `79.5%` | `7950` | `IDRXSavingsVault` (ERC-4626) | Mints `sIDRX` shares to EOA; accrues on-chain yield via `distributeYield` |
| **Tax Escrow Reserve** | `0.5%` | `50` | `TaxEscrowVault` | Locked in rolling 30-day `TaxCycle` cohorts for monthly SPT filing |

---

## System Architecture

<p align="center">
  <img src="./assets/kora-architecture-flow.svg" alt="Kora-PayFi Atomic EIP-7702 Architecture Flow" width="100%" />
</p>

### Execution Lifecycle

1. **Ingress (`MockIDRX.simulateQRISSettlement`):** The relayer mints 18-decimal `MockIDRX` directly to the merchant EOA with a `keccak256` QRIS reference ID.
2. **Gasless EIP-7702 Execution (`type: 0x04`):**
   - On first payment for an uninitialized EOA, the relayer submits a Type `0x04` transaction carrying the merchant's signed `authorizationList` and EIP-712 `SessionKeyAuthorization` to call `initializeAndAutoSplitWithSig`.
   - On subsequent settlements, the relayer invokes `executeAutoSplit(amount)` under its scoped `authorizedRelayer` session key while sponsoring 100% of Base Sepolia gas.
3. **Atomic Accounting:** Using `Math.mulDiv`, `MerchantAccount7702` computes `taxAmount` (`50 bps`), `savingsAmount` (`7950 bps`), and retains `amount - taxAmount - savingsAmount` (exact `2000 bps` plus at most `2 wei` rounding dust) in the EOA. Both transient approvals return to `0` at transaction end.
4. **Gasless Operational Spend (`EIP-2612`):** To pay suppliers from the 20% operational balance without holding ETH—and without weakening `onlyOwner` on `MerchantAccount7702`—the merchant signs an exact-value `Permit` on `MockIDRX`, which the relayer settles via `permit` + `transferFrom`.

---

## Deployed Contracts — Base Sepolia (`84532`)

All addresses below are EIP-55 checksummed from [`broadcast/DeployBaseSepolia.s.sol/84532/run-latest.json`](./broadcast/DeployBaseSepolia.s.sol/84532/run-latest.json).

| Contract | Purpose | Base Sepolia Address | Explorer |
| :--- | :--- | :--- | :--- |
| `MockIDRX` | 18-decimal ERC-20 + ERC-20Burnable + EIP-2612 Permit | `0xDB42d9b0e3F17e14D7a39945FE672FC7E1c6Bdad` | [BaseScan](https://sepolia.basescan.org/address/0xDB42d9b0e3F17e14D7a39945FE672FC7E1c6Bdad) |
| `TaxEscrowVault` | 0.5% PPh Final escrow with 30-day rolling `TaxCycle` lock | `0x27789A2f6eC79dd69E3c8D53C2466E14BFfdCC93` | [BaseScan](https://sepolia.basescan.org/address/0x27789A2f6eC79dd69E3c8D53C2466E14BFfdCC93) |
| `IDRXSavingsVault` | ERC-4626 vault (`sIDRX`, `_decimalsOffset() = 3`) | `0xB6C43d664560206011Eaaddf49d351Fd49e6A0dA` | [BaseScan](https://sepolia.basescan.org/address/0xB6C43d664560206011Eaaddf49d351Fd49e6A0dA) |
| `MerchantAccount7702` | EIP-7702 singleton implementation (`ERC-7201` isolated) | `0x527336E72F31840Af45ab3bddfD7d3958Bf5758F` | [BaseScan](https://sepolia.basescan.org/address/0x527336E72F31840Af45ab3bddfD7d3958Bf5758F) |
| Deployer / Strategist | Initial `DEFAULT_ADMIN_ROLE` & `STRATEGIST_ROLE` | `0x86B6346984F6f9380A94BC0D2C006044649f2077` | [BaseScan](https://sepolia.basescan.org/address/0x86B6346984F6f9380A94BC0D2C006044649f2077) |

---

## Security Model & Audit Invariants

| Invariant | Implementation Detail |
| :--- | :--- |
| **ERC-7201 Storage Isolation** | All persistent EOA state resides at slot `0xed0812872645e01d391aa6fbcdfef7861fc3becde81892489a6722f356ce9700` (`kora.payfi.storage.MerchantAccount7702`). Root slots `0..N` remain untouched (`0x0`), preventing storage collision when an EOA re-delegates across wallet implementations. |
| **Stateless Reentrancy & EIP-712** | Uses OpenZeppelin v5 `ReentrancyGuardTransient` (`TSTORE`/`TLOAD`, EIP-1153) and computes the EIP-712 domain separator dynamically against `address(this)` and `block.chainid` with zero persistent storage footprint. |
| **Session Key Privilege Boundary** | `authorizedRelayer` can exclusively invoke `executeAutoSplit`. Any attempt to call `withdrawOperational`, `withdrawNativeETH`, `transferOwnership`, `setAuthorizedRelayer`, or `revokeRelayer` reverts with `UnauthorizedNotOwner`. |
| **Anti Lock-Reset DoS (`TaxEscrowVault`)** | Daily QRIS inflows accumulate inside the active 30-day `TaxCycle` without extending its `unlockTimestamp`. Once matured (`block.timestamp >= unlockTimestamp`), prior-month tax remains immediately claimable while new sales roll into `cycleId + 1`. |
| **ERC-4626 Inflation Protection** | `MockIDRX` uses `18` decimals to prevent micro-yield truncation, and `IDRXSavingsVault` overrides `_decimalsOffset() = 3` (virtual shares) for 0-wei rounding loss on first deposit. Emergency `pause()` halts deposits while leaving `withdraw`/`redeem` non-custodially open. |
| **Strict Value Conservation** | Fuzz-tested across 1,000 runs (`200 wei` to `1e30 wei`): `taxLocked + vaultAssets + liquidOperational == grossAmount` with zero value leakage and zero residual ERC-20 allowances. |

---

## Relayer REST API (`/relayer`)

| Method | Endpoint | Request Payload | Action |
| :---: | :--- | :--- | :--- |
| `GET` | `/api/health` | — | Relayer ETH gas balance, RPC status, demo merchant address, and contract registry |
| `GET` | `/api/qris/transactions` | `?merchant=0x...` | Session log of gasless auto-split transactions |
| `POST` | `/api/qris/simulate-payment` | `{ merchantAddress, amountIDR }` | Mints `MockIDRX` and broadcasts EIP-7702 `executeAutoSplit` (`20% / 79.5% / 0.5%`) |
| `POST` | `/api/vault/simulate-yield` | `{ yieldAmountIDR? }` | Injects yield (`default: 5000` IDRX) via `distributeYield` (or direct vault mint fallback) to raise `sIDRX` exchange rate |
| `POST` | `/api/merchant/withdraw-operational` | `{ merchantAddress, toAddress, amountIDR }` | Executes gasless operational spend via EIP-2612 `permit` + `transferFrom` sponsored by relayer |

---

## Repository Layout

```text
meris-protocol/
├── assets/
│   ├── kora-banner.svg                 # Native SMIL/CSS animated repository header
│   └── kora-architecture-flow.svg      # Native SMIL/CSS animated EIP-7702 flow schematic
├── src/                                # Solidity 0.8.28 core contracts
│   ├── MockIDRX.sol
│   ├── TaxEscrowVault.sol
│   ├── IDRXSavingsVault.sol
│   └── MerchantAccount7702.sol
├── test/
│   └── EIP7702MerchantSplit.t.sol      # vm.signDelegation / vm.attachDelegation + fuzz tests
├── script/
│   └── DeployBaseSepolia.s.sol         # Deterministic Base Sepolia deployment script
├── relayer/                            # Node.js + Express + TypeScript + Viem EIP-7702 service
├── frontend/                           # React + Vite + Tailwind CSS + Wagmi + Viem terminal UI
└── foundry.toml
```

---

## Local Verification & Execution

### Prerequisites

- **Foundry** (`solc 0.8.28`, `evm_version = "prague"`)
- **Node.js** `>= 20` and `npm`
- Base Sepolia ETH on the **Relayer** account (Merchant EOA requires `0 ETH`)

### 1. Smart Contract Tests (Foundry)

```bash
git clone https://github.com/nalatif7114/meris-protocol.git
cd meris-protocol
forge install
forge test -vvv
```

### 2. Backend Relayer (`/relayer`)

```bash
cd relayer
cp .env.example .env
# Populate RELAYER_PRIVATE_KEY, optional DEMO_MERCHANT_PRIVATE_KEY, and Base Sepolia contract addresses

npm install
npm run typecheck
npm run dev
# Listening on http://localhost:4000
```

### 3. Frontend Terminal (`/frontend`)

```bash
cd frontend
cp .env.example .env
# Populate Base Sepolia contract addresses and VITE_DEMO_MERCHANT_ADDRESS

npm install
npm run typecheck
npm run dev
# Serving at http://localhost:5173
```

---

## License

[MIT](./LICENSE)
