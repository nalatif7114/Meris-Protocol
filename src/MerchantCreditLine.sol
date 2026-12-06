// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IMerchantCreditLine, IMerchantCreditScoring} from "./interfaces/IMerchantCredit.sol";

/**
 * @title MerchantCreditLine
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Pool fasilitas kredit modal kerja *undercollateralized* berbasis arus kas QRIS on-chain (`IDRX`).
 * @dev Fitur Utama & Invarian Keamanan:
 *      1. Cash-Flow Underwriting: Memvalidasi `creditScore` & `maxCreditLimitIDR` langsung dari
 *         telemetri `MerchantAccount7702.getCreditProfile(merchant)`.
 *      2. Transparent Fixed Facility Fee (`FLAT_FEE_BPS = 200` / 2,0%): Biaya layanan ringan tetap per pencairan
 *         tanpa bunga majemuk yang menjebak arus kas UMKM.
 *      3. Non-Custodial Disbursement Target: Mesmo dieksekusi secara gasless oleh `CREDIT_DISBURSER_ROLE` (Relayer),
 *         dana pinjaman `MockIDRX` SELALU dikirim eksklusif ke alamat EOA `merchant`.
 *      4. Atomic Auto-Repayment Hook (`repayFromSettlement`): Menerima potongan 15% dari setiap settlement QRIS
 *         hingga `activeDebtIDR[merchant] == 0`.
 */
contract MerchantCreditLine is IMerchantCreditLine, AccessControl, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // =============================================================
    //                           CONSTANTS
    // =============================================================

    bytes32 public constant CREDIT_DISBURSER_ROLE = keccak256("CREDIT_DISBURSER_ROLE");

    uint256 public constant BPS_DENOMINATOR = 10_000;

    /// @notice Biaya fasilitas ringan tetap (2,00% = 200 bps) atas pokok pinjaman yang dicairkan.
    uint256 public constant FLAT_FEE_BPS = 200;

    // =============================================================
    //                           IMMUTABLES
    // =============================================================

    IERC20 public immutable IDRX;
    IMerchantCreditScoring public immutable CREDIT_SCORING;

    // =============================================================
    //                            STORAGE
    // =============================================================

    struct LoanAccount {
        uint256 activeCycleOriginDebt; // Total kewajiban siklus pinjaman berjalan (untuk progress bar pelunasan)
        uint256 activeCycleRepaid; // Nominal yang telah terbayar pada siklus berjalan
        uint256 cumulativePrincipalBorrowed;
        uint256 cumulativeRepaid;
        uint64 loanCount;
        uint64 lastDrawTimestamp;
    }

    /// @notice Sisa kewajiban utang aktif (pokok + biaya ringan) tiap merchant dalam 18 desimal IDRX.
    mapping(address merchant => uint256 debt) public override activeDebtIDR;

    /// @notice Detail telemetri siklus pinjaman tiap merchant.
    mapping(address merchant => LoanAccount account) public loanAccounts;

    /// @notice Total utang aktif yang sedang beredar di seluruh merchant.
    uint256 public totalActiveReceivablesIDR;

    /// @notice Akumulasi historis pokok modal kerja yang pernah disalurkan protokol.
    uint256 public totalHistoricalDisbursedIDR;

    // =============================================================
    //                            EVENTS
    // =============================================================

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

    // =============================================================
    //                            ERRORS
    // =============================================================

    error ZeroAddress();
    error ZeroAmount();
    error UnauthorizedCreditCaller(address caller, address merchant);
    error CreditScoreIneligible(uint16 currentScore, uint256 maxCreditLimitIDR);
    error CreditLimitExceeded(uint256 requestedDebt, uint256 maxCreditLimitIDR);
    error InsufficientPoolLiquidity(uint256 availableLiquidity, uint256 requestedPrincipal);
    error NoActiveDebt(address merchant);

    // =============================================================
    //                          CONSTRUCTOR
    // =============================================================

    /**
     * @param idrx_ Alamat kontrak `MockIDRX`.
     * @param creditScoring_ Alamat singleton `MerchantAccount7702` penyedia `getCreditProfile`.
     * @param admin_ Alamat pengelola `DEFAULT_ADMIN_ROLE`.
     * @param disburser_ Alamat Relayer pemegang `CREDIT_DISBURSER_ROLE` untuk pencairan gasless.
     */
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

    // =============================================================
    //                 CORE CREDIT LINE OPERATIONS
    // =============================================================

    /**
     * @notice Mencairkan pinjaman modal kerja `MockIDRX` langsung ke saldo operasional EOA `merchant`.
     * @dev Dapat dipanggil langsung oleh `merchant` atau secara gasless oleh pemegang `CREDIT_DISBURSER_ROLE`.
     *      Dana selalu mendarat di `merchant`, tidak pernah ke `msg.sender`.
     * @param merchant Alamat EOA merchant peminjam.
     * @param amountIDR Nominal pokok modal kerja yang dicairkan (18 desimal IDRX).
     * @return newActiveDebt Total kewajiban aktif merchant setelah pencairan.
     */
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

        // Pastikan total pokok + utang berjalan tidak melampaui plafon kredit terverifikasi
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

    /**
     * @notice Hook pelunasan otomatis (dipanggil oleh `MerchantAccount7702._executeSplit` atau pelunasan manual).
     * @param merchant Alamat EOA merchant yang utangnya dilunasi.
     * @param maxRepayAmount Batas maksimum potongan IDRX yang disediakan pembayar (misal 15% dari QRIS masuk).
     * @return actualRepaid Nominal IDRX aktual yang ditarik untuk mengurangi `activeDebtIDR`.
     */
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

    // =============================================================
    //                 POOL LIQUIDITY & GOVERNANCE
    // =============================================================

    /**
     * @notice Menyuntikkan likuiditas modal kerja `MockIDRX` ke dalam pool kredit.
     */
    function supplyLiquidity(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        IDRX.safeTransferFrom(msg.sender, address(this), amount);
        emit LiquiditySupplied(msg.sender, amount, IDRX.balanceOf(address(this)));
    }

    /**
     * @notice Menarik kelebihan likuiditas menganggur dari pool kredit oleh admin protokol.
     */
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

    // =============================================================
    //                         VIEW HELPERS
    // =============================================================

    /**
     * @notice Mengembalikan ringkasan lengkap status pinjaman & plafon tersedia untuk suatu merchant.
     */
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
