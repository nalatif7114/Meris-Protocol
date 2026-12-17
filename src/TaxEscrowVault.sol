// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @notice 30-day rolling escrow vault for the 0.5% MSME final income tax (`PPh Final` PP 55/2022) deduction.
/// @dev Anti-lock-reset design: accruals within an active 30-day `TaxCycle` accumulate without extending
///      `unlockTimestamp`, preventing daily QRIS traffic or griefing deposits from locking tax funds indefinitely.
contract TaxEscrowVault is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint256 public constant TAX_LOCK_DURATION = 30 days;
    uint256 public constant UMKM_TAX_BPS = 50;

    IERC20 public immutable IDRX;

    struct TaxCycle {
        uint256 amount;
        uint64 startTimestamp;
        uint64 unlockTimestamp;
        bool settled;
    }

    mapping(address merchant => uint256 count) public merchantCycleCount;
    mapping(address merchant => uint256 cycleId) public nextUnsettledCycle;
    mapping(address merchant => mapping(uint256 cycleId => TaxCycle cycle)) public taxCycles;
    mapping(address merchant => address wallet) public taxSettlementWallet;
    mapping(address merchant => uint256 balance) public merchantLockedBalance;
    mapping(address merchant => uint256 totalSettled) public merchantTotalSettled;

    event TaxAccrued(address indexed merchant, uint256 amount, uint256 unlockTimestamp);

    event TaxSettled(
        address indexed merchant,
        address indexed settlementRecipient,
        uint256 amount,
        uint256 indexed cycleId
    );

    event TaxSettlementWalletUpdated(
        address indexed merchant,
        address indexed previousWallet,
        address indexed newWallet
    );

    error ZeroAddress();
    error ZeroAmount();
    error InvalidCycleId(uint256 cycleId);
    error CycleAlreadySettled(uint256 cycleId);
    error TaxStillLocked(uint256 unlockTimestamp, uint256 currentTimestamp);
    error UnauthorizedSettlementCaller(address caller);
    error NothingToSettle();

    constructor(address idrx_) {
        if (idrx_ == address(0)) revert ZeroAddress();
        IDRX = IERC20(idrx_);
    }

    /// @notice Escrows `amount` of `IDRX` tax on behalf of `merchant` into the active or next 30-day cycle.
    /// @param merchant Merchant EOA whose tax balance is credited.
    /// @param amount Amount of `IDRX` (18 decimals) to lock.
    /// @return cycleId Cycle index receiving the accrual.
    /// @return unlockTimestamp Timestamp when the cycle becomes claimable.
    function accrueTax(address merchant, uint256 amount)
        external
        nonReentrant
        returns (uint256 cycleId, uint256 unlockTimestamp)
    {
        if (merchant == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 count = merchantCycleCount[merchant];

        if (count == 0) {
            cycleId = 0;
            unlockTimestamp = _openNewCycle(merchant, cycleId, amount);
            merchantCycleCount[merchant] = 1;
        } else {
            uint256 latestId = count - 1;
            TaxCycle storage latestCycle = taxCycles[merchant][latestId];

            // Open a new 30-day cycle once the latest cycle has matured or settled so prior cycles remain claimable.
            if (latestCycle.settled || block.timestamp >= latestCycle.unlockTimestamp) {
                cycleId = count;
                unlockTimestamp = _openNewCycle(merchant, cycleId, amount);
                merchantCycleCount[merchant] = count + 1;
            } else {
                cycleId = latestId;
                latestCycle.amount += amount;
                unlockTimestamp = latestCycle.unlockTimestamp;
            }
        }

        merchantLockedBalance[merchant] += amount;

        IDRX.safeTransferFrom(msg.sender, address(this), amount);

        emit TaxAccrued(merchant, amount, unlockTimestamp);
    }

    /// @notice Releases matured tax funds for `cycleId` to `merchant` or their designated `taxSettlementWallet`.
    function settleTax(address merchant, uint256 cycleId)
        external
        nonReentrant
        returns (uint256 settledAmount)
    {
        _validateSettlementCaller(merchant);

        uint256 count = merchantCycleCount[merchant];
        if (cycleId >= count) revert InvalidCycleId(cycleId);

        TaxCycle storage cycle = taxCycles[merchant][cycleId];
        if (cycle.settled) revert CycleAlreadySettled(cycleId);
        if (block.timestamp < cycle.unlockTimestamp) {
            revert TaxStillLocked(cycle.unlockTimestamp, block.timestamp);
        }

        settledAmount = cycle.amount;
        cycle.settled = true;
        merchantLockedBalance[merchant] -= settledAmount;
        merchantTotalSettled[merchant] += settledAmount;

        if (cycleId == nextUnsettledCycle[merchant]) {
            _advanceUnsettledPointer(merchant, count);
        }

        address recipient = resolveSettlementRecipient(merchant);
        IDRX.safeTransfer(recipient, settledAmount);

        emit TaxSettled(merchant, recipient, settledAmount, cycleId);
    }

    /// @notice Batch-releases up to `maxCycles` matured tax cycles for `merchant`.
    function settleAllMaturedTax(address merchant, uint256 maxCycles)
        external
        nonReentrant
        returns (uint256 totalPayout)
    {
        _validateSettlementCaller(merchant);
        if (maxCycles == 0) revert ZeroAmount();

        uint256 count = merchantCycleCount[merchant];
        uint256 cursor = nextUnsettledCycle[merchant];
        uint256 processed = 0;
        address recipient = resolveSettlementRecipient(merchant);

        while (cursor < count && processed < maxCycles) {
            TaxCycle storage cycle = taxCycles[merchant][cursor];
            if (!cycle.settled) {
                if (block.timestamp < cycle.unlockTimestamp) {
                    // Cycles are chronologically ordered; subsequent cycles cannot be mature yet.
                    break;
                }
                uint256 amount = cycle.amount;
                cycle.settled = true;
                totalPayout += amount;
                emit TaxSettled(merchant, recipient, amount, cursor);
            }
            unchecked {
                ++cursor;
                ++processed;
            }
        }

        if (totalPayout == 0) revert NothingToSettle();

        nextUnsettledCycle[merchant] = cursor;
        merchantLockedBalance[merchant] -= totalPayout;
        merchantTotalSettled[merchant] += totalPayout;

        IDRX.safeTransfer(recipient, totalPayout);
    }

    /// @notice Configures a dedicated tax payout recipient for `msg.sender`.
    function setTaxSettlementWallet(address newSettlementWallet) external {
        if (newSettlementWallet == address(0)) revert ZeroAddress();
        address previous = taxSettlementWallet[msg.sender];
        taxSettlementWallet[msg.sender] = newSettlementWallet;
        emit TaxSettlementWalletUpdated(msg.sender, previous, newSettlementWallet);
    }

    /// @notice Returns the effective tax settlement recipient for `merchant`.
    function resolveSettlementRecipient(address merchant) public view returns (address) {
        address customWallet = taxSettlementWallet[merchant];
        return customWallet == address(0) ? merchant : customWallet;
    }

    /// @notice Returns the total matured, unsettled `IDRX` tax currently claimable by `merchant`.
    function claimableTaxBalance(address merchant) external view returns (uint256 claimable) {
        uint256 count = merchantCycleCount[merchant];
        for (uint256 i = nextUnsettledCycle[merchant]; i < count; ++i) {
            TaxCycle storage cycle = taxCycles[merchant][i];
            if (!cycle.settled && block.timestamp >= cycle.unlockTimestamp) {
                claimable += cycle.amount;
            }
        }
    }

    function _openNewCycle(address merchant, uint256 cycleId, uint256 amount)
        private
        returns (uint256 unlockTimestamp)
    {
        unlockTimestamp = block.timestamp + TAX_LOCK_DURATION;
        taxCycles[merchant][cycleId] = TaxCycle({
            amount: amount,
            startTimestamp: uint64(block.timestamp),
            unlockTimestamp: uint64(unlockTimestamp),
            settled: false
        });
    }

    function _validateSettlementCaller(address merchant) private view {
        address designatedWallet = taxSettlementWallet[merchant];
        bool isMerchant = msg.sender == merchant;
        bool isDesignatedWallet = designatedWallet != address(0) && msg.sender == designatedWallet;
        if (!isMerchant && !isDesignatedWallet) {
            revert UnauthorizedSettlementCaller(msg.sender);
        }
    }

    function _advanceUnsettledPointer(address merchant, uint256 totalCount) private {
        uint256 cursor = nextUnsettledCycle[merchant];
        while (cursor < totalCount && taxCycles[merchant][cursor].settled) {
            unchecked {
                ++cursor;
            }
        }
        nextUnsettledCycle[merchant] = cursor;
    }
}
