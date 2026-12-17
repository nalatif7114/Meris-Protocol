// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice ERC-4626 yield vault (`sIDRX`) holding the 79.5% merchant savings allocation and swept OpEx surplus.
/// @dev Security invariants:
///      1. `_decimalsOffset() = 3` virtual share offset mitigates first-depositor donation/inflation attacks.
///      2. Non-custodial pause: `pause()` halts new `deposit`/`mint` calls while `withdraw`/`redeem` remain open.
///      3. Optional linear yield vesting (`yieldVestingDuration`) prevents pre-distribution MEV sandwiching.
contract IDRXSavingsVault is ERC4626, AccessControl, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    bytes32 public constant STRATEGIST_ROLE = keccak256("STRATEGIST_ROLE");
    uint64 public constant MAX_VESTING_DURATION = 7 days;

    uint256 public totalYieldDistributed;
    uint256 public lastYieldDistributionTimestamp;
    uint64 public yieldVestingDuration;
    uint64 public vestingEndTimestamp;
    uint256 public vestingAnchorAmount;

    event YieldDistributed(
        address indexed strategist,
        uint256 yieldAmount,
        uint256 effectiveTotalAssets,
        uint256 timestamp
    );

    event YieldVestingDurationUpdated(uint64 previousDuration, uint64 newDuration);

    error ZeroAddress();
    error ZeroYieldAmount();
    error EmptyVaultCannotDistributeYield();
    error VestingDurationTooLong(uint64 requested, uint64 maxAllowed);

    /// @param asset_ Underlying `MockIDRX` token contract.
    /// @param admin_ Address granted `DEFAULT_ADMIN_ROLE`.
    /// @param strategist_ Address granted `STRATEGIST_ROLE` for yield distribution.
    constructor(IERC20 asset_, address admin_, address strategist_)
        ERC20("Kora Savings IDRX", "sIDRX")
        ERC4626(asset_)
    {
        if (address(asset_) == address(0) || admin_ == address(0) || strategist_ == address(0)) {
            revert ZeroAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin_);
        _grantRole(STRATEGIST_ROLE, strategist_);
    }

    /// @notice Injects `amount` of `IDRX` yield into the vault, raising `totalAssets() / totalSupply()`.
    /// @param amount Amount of `IDRX` transferred from the strategist to the vault.
    function distributeYield(uint256 amount) external onlyRole(STRATEGIST_ROLE) nonReentrant {
        if (amount == 0) revert ZeroYieldAmount();
        if (totalSupply() == 0) revert EmptyVaultCannotDistributeYield();

        uint64 duration = yieldVestingDuration;
        if (duration > 0) {
            uint256 carryOver = unvestedYield();
            vestingAnchorAmount = carryOver + amount;
            vestingEndTimestamp = uint64(block.timestamp) + duration;
        }

        totalYieldDistributed += amount;
        lastYieldDistributionTimestamp = block.timestamp;

        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);

        emit YieldDistributed(msg.sender, amount, totalAssets(), block.timestamp);
    }

    /// @notice Configures the linear yield vesting window (`0` for instant accrual, up to `MAX_VESTING_DURATION`).
    function setYieldVestingDuration(uint64 newDuration) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newDuration > MAX_VESTING_DURATION) {
            revert VestingDurationTooLong(newDuration, MAX_VESTING_DURATION);
        }
        if (newDuration == 0) {
            vestingAnchorAmount = 0;
            vestingEndTimestamp = 0;
        }
        uint64 previous = yieldVestingDuration;
        yieldVestingDuration = newDuration;
        emit YieldVestingDurationUpdated(previous, newDuration);
    }

    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice Returns the yield amount still locked in the active linear vesting schedule.
    function unvestedYield() public view returns (uint256) {
        uint64 duration = yieldVestingDuration;
        if (duration == 0) return 0;
        uint64 end = vestingEndTimestamp;
        if (block.timestamp >= end) return 0;
        return Math.mulDiv(vestingAnchorAmount, end - block.timestamp, duration);
    }

    /// @notice Returns effective assets backing shares (physical balance minus unvested yield).
    function totalAssets() public view override returns (uint256) {
        uint256 rawBalance = super.totalAssets();
        uint256 lockedYield = unvestedYield();
        return rawBalance > lockedYield ? rawBalance - lockedYield : 0;
    }

    function maxDeposit(address receiver) public view override returns (uint256) {
        if (paused()) return 0;
        return super.maxDeposit(receiver);
    }

    function maxMint(address receiver) public view override returns (uint256) {
        if (paused()) return 0;
        return super.maxMint(receiver);
    }

    /// @dev `10^3` virtual shares offset against ERC-4626 donation/inflation attacks.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 3;
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares)
        internal
        override
        whenNotPaused
        nonReentrant
    {
        super._deposit(caller, receiver, assets, shares);
    }

    /// @dev Intentionally omits `whenNotPaused` so merchants retain non-custodial exit during emergencies.
    function _withdraw(
        address caller,
        address receiver,
        address owner,
        uint256 assets,
        uint256 shares
    ) internal override nonReentrant {
        super._withdraw(caller, receiver, owner, assets, shares);
    }
}
