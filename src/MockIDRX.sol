// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/**
 * @title MockIDRX
 * @author Kora-PayFi Engineering
 * @notice Programmable Rupiah Stablecoin (Mock IDRX) untuk simulasi settlement QRIS di Base Sepolia.
 * @dev Keputusan Arsitektur & Audit (`decimals() = 18` vs `2`):
 *      Meskipun fiat Rupiah memiliki 2 angka desimal (sen), standar `decimals() = 18` dipilih secara sengaja
 *      untuk kompatibilitas dan keamanan optimal dengan ERC-4626 (`IDRXSavingsVault`):
 *      1. Akurasi Akrual Yield Harian: Pada `decimals() = 2`, distribusi yield mikro (misal ~4% APY / 365 hari
 *         = ~0.0109% per hari) pada saldo UMKM kecil rentan mengalami pembulatan ke bawah menjadi `0` (truncation loss).
 *      2. Mitigasi ERC-4626 Inflation/Donation Attack: Presisi 18 desimal (ditambah `_decimalsOffset()` di vault)
 *         membuat manipulasi nilai tukar share oleh pendeposit pertama menjadi tidak layak secara ekonomi (`10^16`x lebih mahal).
 *      3. Komposabilitas Ekosistem DeFi Base: Kompatibel langsung dengan matematika WAD (`1e18`) tanpa adapter konversi.
 */
contract MockIDRX is ERC20, ERC20Burnable, ERC20Permit {
    /// @notice Dilempar ketika nominal mint/settlement bernilai nol.
    error ZeroAmount();

    /**
     * @notice Event simulasi settlement pembayaran QRIS off-chain ke on-chain IDRX.
     * @param merchant Alamat EOA merchant UMKM penerima dana.
     * @param amount Nominal IDRX (dalam 18 desimal) yang dicetak.
     * @param qrisReferenceId Hash referensi unik transaksi QRIS (RRN / Acquirer Reference).
     * @param timestamp Waktu blok saat settlement terjadi.
     */
    event QRISPaymentSettled(
        address indexed merchant,
        uint256 amount,
        bytes32 indexed qrisReferenceId,
        uint256 timestamp
    );

    constructor() ERC20("Mock Indonesian Rupiah", "IDRX") ERC20Permit("Mock Indonesian Rupiah") {}

    /**
     * @notice Mengembalikan presisi 18 desimal untuk kompatibilitas penuh ERC-4626.
     */
    function decimals() public pure override returns (uint8) {
        return 18;
    }

    /**
     * @notice Fungsi mint publik untuk pengujian dan simulasi on-ramp QRIS masuk di Base Sepolia.
     * @param to Alamat tujuan penerima token IDRX.
     * @param amount Jumlah token yang dicetak (1 IDRX = 1e18 unit).
     */
    function mint(address to, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _mint(to, amount);
    }

    /**
     * @notice Helper khusus simulasi webhook acquirer QRIS dengan jejak audit referensi transaksi.
     * @param merchant Alamat EOA merchant UMKM penerima pembayaran.
     * @param amount Jumlah token IDRX yang masuk.
     * @param qrisReferenceId ID referensi transaksi QRIS untuk rekonsiliasi off-chain.
     */
    function simulateQRISSettlement(address merchant, uint256 amount, bytes32 qrisReferenceId) external {
        if (amount == 0) revert ZeroAmount();
        _mint(merchant, amount);
        emit QRISPaymentSettled(merchant, amount, qrisReferenceId, block.timestamp);
    }
}
