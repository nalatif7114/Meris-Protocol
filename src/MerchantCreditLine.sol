// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IMerchantCreditLine, IMerchantCreditScoring} from "./interfaces/IMerchantCredit.sol";

/// @notice Undercollateralized `IDRX` working-capital pool underwritten by on-chain QRIS cash-flow telemetry.
/// @dev Disbursed principal always transfers exclusively to `merchant` even when triggered gaslessly by
///      `CREDIT_DISBURSER_ROLE`, with a flat 2.00% (`200 bps`) facility fee and atomic settlement auto-repayment.
contract MerchantCreditLine is IMerchantCreditLine, AccessControl, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    bytes32 public constant CREDIT_DISBURSER_ROLE = keccak256("CREDIT_DISBURSER_ROLE");
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant FLAT_FEE_BPS = 200;

    IERC20 public immutable IDRX;
    IMerchantCreditScoring public immutable CREDIT_SCORING;

    struct LoanAccount {
        uint256 activeCycleOriginDebt;
        uint256 activeCycleRepaid;
        uint256 cumulativePrincipalBorrowed;
        uint256 cumulativeRepaid;
        uint64 loanCount;
        uint64 lastDrawTimestamp;
    }

    mapping(address merchant => uint256 debt) public override activeDebtIDR;
    mapping(address merchant => LoanAccount account) public loanAccounts;

    uint256 public totalActiveReceivablesIDR;
    uint256 public totalHistoricalDisbursedIDR;

    event LiquiditySupplied(address indexed provider, uint256 amount, uint256 poolAvailableLiquidity);
    event LiquidityWithdrawn(address indexed recipient, uint256 amount);

    event CreditDrawn(
        address indexed merchant,
        address indexed executor,
        uint256 principalIDR,
        uint256 feeIDR,
        uint256 newActiveDebtIDR,
        uint16 creditScoreAtDraw
    );

    event CreditRepaidFromSettlement(
        address indexed merchant,
        address indexed payer,
        uint256 repaidIDR,
        uint256 remainingDebtIDR
    );

    error ZeroAddress();
    error ZeroAmount();
    error UnauthorizedCreditCaller(address caller, address merchant);
    error CreditScoreIneligible(uint16 currentScore, uint256 maxCreditLimitIDR);
    error CreditLimitExceeded(uint256 requestedDebt, uint256 maxCreditLimitIDR);
    error InsufficientPoolLiquidity(uint256 availableLiquidity, uint256 requestedPrincipal);
    error NoActiveDebt(address merchant);

    /// @param idrx_ `MockIDRX` token contract.
    /// @param creditScoring_ `MerchantAccount7702` singleton providing `getCreditProfile`.
    /// @param admin_ Address granted `DEFAULT_ADMIN_ROLE`.
    /// @param disburser_ Relayer address granted `CREDIT_DISBURSER_ROLE` for gasless draws.
    constructor(address idrx_, address creditScoring_, address admin_, address disburser_) {
        if (idrx_ == address(0) || creditScoring_ == address(0) || admin_ == address(0) || disburser_ == address(0)) {
            revert ZeroAddress();
        }

        IDRX = IERC20(idrx_);
        CREDIT_SCORING = IMerchantCreditScoring(creditScoring_);

        _grantRole(DEFAULT_ADMIN_ROLE, admin_);
        _grantRole(CREDIT_DISBURSER_ROLE, admin_);
        _grantRole(CREDIT_DISBURSER_ROLE, disburser_);
    }

    /// @notice Disburses `amountIDR` of working-capital principal directly to `merchant`.
    /// @param merchant Borrowing merchant EOA.
    /// @param amountIDR Principal amount to draw (18-decimal `IDRX`).
    /// @return newActiveDebt Total active debt (including the 2% flat facility fee) after disbursement.
    function drawCredit(address merchant, uint256 amountIDR)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 newActiveDebt)
    {
        if (merchant == address(0)) revert ZeroAddress();
        if (amountIDR == 0) revert ZeroAmount();

        if (msg.sender != merchant && !hasRole(CREDIT_DISBURSER_ROLE, msg.sender)) {
            revert UnauthorizedCreditCaller(msg.sender, merchant);
        }

        IMerchantCreditScoring.CreditProfile memory profile = CREDIT_SCORING.getCreditProfile(merchant);
        if (!profile.eligible || profile.maxCreditLimitIDR == 0) {
            revert CreditScoreIneligible(profile.creditScore, profile.maxCreditLimitIDR);
        }

        uint256 currentDebt = activeDebtIDR[merchant];
        uint256 feeIDR = Math.mulDiv(amountIDR, FLAT_FEE_BPS, BPS_DENOMINATOR);
        uint256 addedObligation = amountIDR + feeIDR;

        if (currentDebt + amountIDR > profile.maxCreditLimitIDR) {
            revert CreditLimitExceeded(currentDebt + amountIDR, profile.maxCreditLimitIDR);
        }

        uint256 poolBalance = IDRX.balanceOf(address(this));
        if (poolBalance < amountIDR) {
            revert InsufficientPoolLiquidity(poolBalance, amountIDR);
        }

        newActiveDebt = currentDebt + addedObligation;
        activeDebtIDR[merchant] = newActiveDebt;
        totalActiveReceivablesIDR += addedObligation;
        totalHistoricalDisbursedIDR += amountIDR;

        LoanAccount storage acct = loanAccounts[merchant];
        if (currentDebt == 0) {
            acct.activeCycleOriginDebt = addedObligation;
            acct.activeCycleRepaid = 0;
        } else {
            acct.activeCycleOriginDebt += addedObligation;
        }
        acct.cumulativePrincipalBorrowed += amountIDR;
        acct.lastDrawTimestamp = uint64(block.timestamp);
        unchecked {
            acct.loanCount += 1;
        }

        IDRX.safeTransfer(merchant, amountIDR);

        emit CreditDrawn(merchant, msg.sender, amountIDR, feeIDR, newActiveDebt, profile.creditScore);
    }

    /// @notice Deducts up to `maxRepayAmount` from `msg.sender` toward `merchant`'s active debt.
    /// @return actualRepaid Actual `IDRX` amount pulled (capped at `activeDebtIDR[merchant]`).
    function repayFromSettlement(address merchant, uint256 maxRepayAmount)
        external
        override
        nonReentrant
        returns (uint256 actualRepaid)
    {
        if (merchant == address(0)) revert ZeroAddress();
        if (maxRepayAmount == 0) revert ZeroAmount();

        uint256 currentDebt = activeDebtIDR[merchant];
        if (currentDebt == 0) revert NoActiveDebt(merchant);

        actualRepaid = maxRepayAmount < currentDebt ? maxRepayAmount : currentDebt;
        uint256 remainingDebt = currentDebt - actualRepaid;

        activeDebtIDR[merchant] = remainingDebt;
        totalActiveReceivablesIDR -= actualRepaid;

        LoanAccount storage acct = loanAccounts[merchant];
        acct.activeCycleRepaid += actualRepaid;
        acct.cumulativeRepaid += actualRepaid;
        if (remainingDebt == 0) {
            acct.activeCycleOriginDebt = 0;
            acct.activeCycleRepaid = 0;
        }

        IDRX.safeTransferFrom(msg.sender, address(this), actualRepaid);

        emit CreditRepaidFromSettlement(merchant, msg.sender, actualRepaid, remainingDebt);
    }

    /// @notice Supplies `amount` of `IDRX` liquidity into the credit pool.
    function supplyLiquidity(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        IDRX.safeTransferFrom(msg.sender, address(this), amount);
        emit LiquiditySupplied(msg.sender, amount, IDRX.balanceOf(address(this)));
    }

    /// @notice Withdraws idle `IDRX` pool liquidity to `to`.
    function withdrawLiquidity(address to, uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        IDRX.safeTransfer(to, amount);
        emit LiquidityWithdrawn(to, amount);
    }

    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice Returns the full loan status, credit eligibility, and available borrow headroom for `merchant`.
    function getMerchantLoanSummary(address merchant)
        external
        view
        returns (
            uint256 debtIDR,
            uint256 creditLimitIDR,
            uint256 availableBorrowIDR,
            uint16 creditScore,
            bool eligible,
            uint256 cycleOriginDebtIDR,
            uint256 cycleRepaidIDR,
            uint256 poolLiquidityIDR
        )
    {
        IMerchantCreditScoring.CreditProfile memory profile = CREDIT_SCORING.getCreditProfile(merchant);
        LoanAccount storage acct = loanAccounts[merchant];

        debtIDR = activeDebtIDR[merchant];
        creditLimitIDR = profile.maxCreditLimitIDR;
        availableBorrowIDR = creditLimitIDR > debtIDR ? creditLimitIDR - debtIDR : 0;
        creditScore = profile.creditScore;
        eligible = profile.eligible;
        cycleOriginDebtIDR = acct.activeCycleOriginDebt;
        cycleRepaidIDR = acct.activeCycleRepaid;
        poolLiquidityIDR = IDRX.balanceOf(address(this));
    }
}
