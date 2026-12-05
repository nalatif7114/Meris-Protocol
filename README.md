# 🏛️ Meris Protocol (`meris-protocol`)

> **Programmable On-Chain Treasury, Automated QRIS Settlement & Tax Escrow powered by EIP-7702 and ERC-4626.**

*Meris* ($\mu\epsilon\rho\acute{\iota}\varsigma$, Ancient Greek for *"share"* or *"allocation"*) is a non-custodial PayFi and on-chain banking protocol tailored for Indonesian Micro, Small, and Medium Enterprises (MSMEs / UMKM). By leveraging post-Pectra **EIP-7702 EOA delegation**, Meris transforms a standard merchant wallet into a programmable smart treasury without requiring wallet migration or native ETH for gas.

---

## 💡 The Problem & Solution

Indonesian merchants accepting digital payments (QRIS) often struggle with manual cash-flow segregation—mixing daily operational liquidity, long-term business savings, and monthly tax obligations (**PPh Final UMKM 0.5%**).

**Meris Protocol** solves this at the protocol level. Every time an incoming **IDRX** (Indonesian Rupiah stablecoin) payment settles to a merchant's EOA, a gasless relayer triggers an atomic **EIP-7702** execution that splits the funds in a single transaction:

| Allocation | Share | Destination | Purpose |
| :--- | :--- | :--- | :--- |
| **Operational Liquidity** | `20.0%` (`2000 bps`) | Merchant EOA | Liquid working capital ready for instant daily expenses |
| **Yield-Bearing Savings** | `79.5%` (`7950 bps`) | `IDRXSavingsVault` (**ERC-4626**) | Auto-compounding on-chain treasury yield |
| **Tax Escrow** | `0.5%` (`50 bps`) | `TaxEscrowVault` | 30-day time-locked reserve dedicated to monthly tax filing |

---

## 🏗️ System Architecture

```text
  [Customer QRIS Payment]
            │
            ▼ (Webhook / Mock Settlement)
  [Gasless Relayer (Viem)] ──(EIP-7702 Type 0x04 Tx)──┐
                                                      ▼
                                         [Merchant EOA (Delegated)]
                                         (MerchantAccount7702.sol)
                                           ├── 20.0% ──► Liquid Merchant Balance
                                           ├── 79.5% ──► IDRXSavingsVault (ERC-4626)
                                           └──  0.5% ──► TaxEscrowVault (Time-Locked)
