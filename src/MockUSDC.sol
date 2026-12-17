// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @notice 6-decimal USD stablecoin (`USDC`) with EIP-2612 `permit` and testnet faucet for cross-currency QRIS flows.
contract MockUSDC is ERC20, ERC20Burnable, ERC20Permit {
    error ZeroAmount();

    uint256 public constant DEFAULT_FAUCET_AMOUNT = 1_000e6;

    event TouristFaucetMinted(address indexed recipient, uint256 amount);

    constructor() ERC20("Mock USD Coin", "USDC") ERC20Permit("Mock USD Coin") {}

    /// @notice Matches canonical 6-decimal precision of Circle `USDC` on Base.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mints `amount` (6 decimals) of `USDC` to `to`.
    function mint(address to, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _mint(to, amount);
    }

    /// @notice Mints `amount` (6 decimals) of `USDC` to `to` and emits `TouristFaucetMinted`.
    function faucet(address to, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _mint(to, amount);
        emit TouristFaucetMinted(to, amount);
    }

    /// @notice Mints `DEFAULT_FAUCET_AMOUNT` (`1,000 USDC`) to `msg.sender`.
    function claimFaucet() external {
        _mint(msg.sender, DEFAULT_FAUCET_AMOUNT);
        emit TouristFaucetMinted(msg.sender, DEFAULT_FAUCET_AMOUNT);
    }
}
