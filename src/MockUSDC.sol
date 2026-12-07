// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/**
 * @title MockUSDC
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Stablecoin USD 6 desimal (`USDC`) dengan dukungan EIP-2612 `permit` dan faucet publik
 *         untuk simulasi pembayaran lintas mata uang (turis/pelanggan internasional) di Base Sepolia.
 */
contract MockUSDC is ERC20, ERC20Burnable, ERC20Permit {
    /// @notice Dilempar ketika nominal mint/faucet bernilai nol.
    error ZeroAmount();

    /// @notice Nominal default klaim faucet mandiri: 1.000 USDC (`1_000e6`).
    uint256 public constant DEFAULT_FAUCET_AMOUNT = 1_000e6;

    /**
     * @notice Dipancarkan ketika token `MockUSDC` dicetak melalui faucet simulasi turis.
     * @param recipient Alamat dompet penerima USDC.
     * @param amount Jumlah unit USDC (6 desimal) yang dicetak.
     */
    event TouristFaucetMinted(address indexed recipient, uint256 amount);

    constructor() ERC20("Mock USD Coin", "USDC") ERC20Permit("Mock USD Coin") {}

    /**
     * @notice Mengikuti standar presisi `USDC` Circle di jaringan Base (`6` angka desimal).
     */
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /**
     * @notice Mencetak `USDC` untuk pengujian dan simulasi pembayaran lintas mata uang di Base Sepolia.
     * @param to Alamat penerima token USDC.
     * @param amount Jumlah unit USDC (1 USDC = `1_000_000` / `1e6`).
     */
    function mint(address to, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _mint(to, amount);
    }

    /**
     * @notice Faucet eksplisit untuk dompet simulasi turis/internasional beserta jejak event.
     * @param to Alamat penerima token USDC.
     * @param amount Jumlah unit USDC dalam 6 desimal.
     */
    function faucet(address to, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _mint(to, amount);
        emit TouristFaucetMinted(to, amount);
    }

    /**
     * @notice Klaim cepat 1.000 USDC langsung ke `msg.sender` untuk pengujian interaktif.
     */
    function claimFaucet() external {
        _mint(msg.sender, DEFAULT_FAUCET_AMOUNT);
        emit TouristFaucetMinted(msg.sender, DEFAULT_FAUCET_AMOUNT);
    }
}
