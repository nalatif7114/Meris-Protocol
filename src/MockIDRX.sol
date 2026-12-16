// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @notice Programmable 18-decimal Rupiah stablecoin (`IDRX`) for Base Sepolia QRIS settlement.
/// @dev Uses 18 decimals (WAD) rather than 2 fiat decimals to avoid daily micro-yield truncation in
///      ERC-4626 (`IDRXSavingsVault`) and strengthen virtual-share inflation resistance.
contract MockIDRX is ERC20, ERC20Burnable, ERC20Permit {
    error ZeroAmount();

    event QRISPaymentSettled(
        address indexed merchant,
        uint256 amount,
        bytes32 indexed qrisReferenceId,
        uint256 timestamp
    );

    constructor() ERC20("Mock Indonesian Rupiah", "IDRX") ERC20Permit("Mock Indonesian Rupiah") {}

    function decimals() public pure override returns (uint8) {
        return 18;
    }

    /// @notice Mints `amount` (18 decimals) of `IDRX` to `to` for testnet settlement simulation.
    function mint(address to, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _mint(to, amount);
    }

    /// @notice Simulates an incoming QRIS acquirer settlement webhook and emits reconciliation metadata.
    function simulateQRISSettlement(address merchant, uint256 amount, bytes32 qrisReferenceId) external {
        if (amount == 0) revert ZeroAmount();
        _mint(merchant, amount);
        emit QRISPaymentSettled(merchant, amount, qrisReferenceId, block.timestamp);
    }
}
