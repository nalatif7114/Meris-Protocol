// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MerchantAccount7702} from "./MerchantAccount7702.sol";

/**
 * @title KoraSwapRouter
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Router likuiditas lintas mata uang deterministik (`USDC` 6 desimal -> `IDRX` 18 desimal)
 *         untuk pembayaran QRIS turis/internasional dengan penyelesaian atomik ke brankas EIP-7702 merchant.
 * @dev Fitur Keamanan & Arsitektur Stage 7:
 *      1. Atomic Swap + Split Settlement: Dalam 1 transaksi tunggal menarik `USDC` dari pelanggan,
 *         mengonversi ke `IDRX` berdasarkan kurs on-chain (default `1 USDC = 16.000 IDRX`), mengirim
 *         `IDRX` ke EOA merchant, dan langsung memanggil `MerchantAccount7702.executeSplitSettlement`
 *         (mencakup potongan cicilan 15% jika ada utang aktif + split 20% OpEx / 79,5% sIDRX / 0,5% Pajak).
 *      2. Slippage Guard (`minIdrxOut`): Melindungi pembayar dan merchant dari perubahan kurs mendadak.
 *      3. EIP-1153 Transient Reentrancy Guard: Menggunakan `ReentrancyGuardTransient` (`TSTORE`/`TLOAD`).
 *      4. EIP-7702 Bytecode Verification: Memastikan `merchant` benar-benar memiliki kode delegasi
 *         `0xef0100 || MERCHANT_ACCOUNT_IMPL` sebelum dana `IDRX` dikirimkan.
 */
contract KoraSwapRouter is AccessControl, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // =============================================================
    //                           CONSTANTS
    // =============================================================

    bytes32 public constant RATE_GOVERNOR_ROLE = keccak256("RATE_GOVERNOR_ROLE");

    /// @notice Satu unit utuh `USDC` (6 angka desimal = `1_000_000`).
    uint256 public constant USDC_UNIT = 1e6;

    /// @notice Kurs referensi awal: `1 USDC = 16.000 IDRX` (dalam 18 desimal IDRX).
    uint256 public constant DEFAULT_EXCHANGE_RATE = 16_000e18;

    // =============================================================
    //                           IMMUTABLES
    // =============================================================

    /// @notice Kontrak token pembayaran masuk `MockUSDC` (6 desimal).
    IERC20 public immutable USDC;

    /// @notice Kontrak token penyelesaian domestik `MockIDRX` (18 desimal).
    IERC20 public immutable IDRX;

    /// @notice Alamat singleton implementasi `MerchantAccount7702` yang terverifikasi.
    address public immutable MERCHANT_ACCOUNT_IMPL;

    // =============================================================
    //                            STORAGE
    // =============================================================

    /// @notice Kurs konversi aktif dalam wei IDRX (18 desimal) per `1.000.000` unit (1 utuh) USDC.
    uint256 public exchangeRateIdrxPerUsdc;

    /// @notice Akumulasi historis volume `USDC` (6 desimal) yang ditukar melalui router.
    uint256 public totalUsdcSwapped;

    /// @notice Akumulasi historis volume `IDRX` (18 desimal) yang diselesaikan ke merchant.
    uint256 public totalIdrxSettled;

    /// @notice Jumlah total transaksi penyelesaian lintas mata uang yang berhasil.
    uint256 public crossCurrencySettlementCount;

    // =============================================================
    //                            EVENTS
    // =============================================================

    event ExchangeRateUpdated(uint256 previousRateIdrxPerUsdc, uint256 newRateIdrxPerUsdc, address indexed governor);

    event IdrxLiquiditySupplied(address indexed provider, uint256 amountIdrx, uint256 availableIdrxReserve);

    event ReserveWithdrawn(address indexed token, address indexed recipient, uint256 amount);

    event CrossCurrencyQRISSettled(
        address indexed merchant,
        address indexed payer,
        bytes32 indexed qrisReferenceId,
        uint256 usdcAmountIn,
        uint256 idrxAmountOut,
        uint256 exchangeRateUsed,
        uint256 repaidAmount,
        uint256 taxAmount,
        uint256 totalSavingsAmount,
        uint256 operationalAmount
    );

    // =============================================================
    //                            ERRORS
    // =============================================================

    error ZeroAddress();
    error ZeroAmount();
    error InvalidExchangeRate();
    error TokenPairIdentical();
    error MerchantNotDelegatedTo7702(address merchant, address expectedImplementation);
    error SlippageExceeded(uint256 actualIdrxOut, uint256 minIdrxOut);
    error InsufficientIdrxLiquidity(uint256 availableIdrx, uint256 requiredIdrx);

    // =============================================================
    //                          CONSTRUCTOR
    // =============================================================

    /**
     * @param usdc_ Alamat kontrak `MockUSDC` (6 desimal).
     * @param idrx_ Alamat kontrak `MockIDRX` (18 desimal).
     * @param merchantAccountImpl_ Alamat singleton `MerchantAccount7702`.
     * @param admin_ Alamat pengelola `DEFAULT_ADMIN_ROLE` dan `RATE_GOVERNOR_ROLE`.
     * @param initialRateIdrxPerUsdc_ Kurs awal dalam wei IDRX per 1 USDC (gunakan `0` untuk default `16_000e18`).
     */
    constructor(
        address usdc_,
        address idrx_,
        address merchantAccountImpl_,
        address admin_,
        uint256 initialRateIdrxPerUsdc_
    ) {
        if (usdc_ == address(0) || idrx_ == address(0) || merchantAccountImpl_ == address(0) || admin_ == address(0)) {
            revert ZeroAddress();
        }
        if (usdc_ == idrx_) revert TokenPairIdentical();

        uint256 rate = initialRateIdrxPerUsdc_ == 0 ? DEFAULT_EXCHANGE_RATE : initialRateIdrxPerUsdc_;

        USDC = IERC20(usdc_);
        IDRX = IERC20(idrx_);
        MERCHANT_ACCOUNT_IMPL = merchantAccountImpl_;
        exchangeRateIdrxPerUsdc = rate;

        _grantRole(DEFAULT_ADMIN_ROLE, admin_);
        _grantRole(RATE_GOVERNOR_ROLE, admin_);

        emit ExchangeRateUpdated(0, rate, admin_);
    }

    // =============================================================
    //        CORE ATOMIC USDC -> IDRX -> EIP-7702 SETTLEMENT
    // =============================================================

    /**
     * @notice Menerima pembayaran `USDC` dari `msg.sender`, menukarnya menjadi `IDRX` secara atomik,
     *         dan langsung mengeksekusi `MerchantAccount7702.executeSplitSettlement` pada EOA `merchant`.
     * @param merchant Alamat EOA merchant UMKM yang telah terdelegasi EIP-7702.
     * @param usdcAmountIn Nominal pembayaran masuk dalam `USDC` (6 desimal, mis. `10e6` = 10 USDC).
     * @param minIdrxOut Batas minimum `IDRX` (18 desimal) yang wajib diterima setelah konversi kurs.
     * @param qrisReferenceId Hash referensi unik invoice QRIS lintas negara.
     * @return idrxOut Jumlah `IDRX` (18 desimal) hasil konversi yang masuk ke settlement merchant.
     * @return outcome Rincian alokasi 3 brankas (+ cicilan otomatis & auto-sweep jika aktif).
     */
    function swapUsdcAndSettle(
        address merchant,
        uint256 usdcAmountIn,
        uint256 minIdrxOut,
        bytes32 qrisReferenceId
    ) external whenNotPaused nonReentrant returns (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory outcome) {
        return _swapAndSettleFrom(msg.sender, merchant, usdcAmountIn, minIdrxOut, qrisReferenceId);
    }

    /**
     * @notice Varian tanpa gas (*gasless*) bagi dompet pelanggan/turis menggunakan tanda tangan EIP-2612 `permit`
     *         pada `MockUSDC`, disiarkan oleh Relayer dalam 1 transaksi atomik.
     */
    function swapUsdcWithPermitAndSettle(
        address payer,
        address merchant,
        uint256 usdcAmountIn,
        uint256 minIdrxOut,
        bytes32 qrisReferenceId,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external whenNotPaused nonReentrant returns (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory outcome) {
        if (payer == address(0)) revert ZeroAddress();

        // Pola permit tahan front-running (apabila permit telah disubmit di mempool, lanjutkan dengan allowance yang ada)
        try IERC20Permit(address(USDC)).permit(payer, address(this), usdcAmountIn, deadline, v, r, s) {} catch {}

        return _swapAndSettleFrom(payer, merchant, usdcAmountIn, minIdrxOut, qrisReferenceId);
    }

    // =============================================================
    //               QUOTE, LIQUIDITY & RATE GOVERNANCE
    // =============================================================

    /**
     * @notice Menghitung nominal `IDRX` (18 desimal) untuk input `usdcAmountIn` (6 desimal) pada kurs aktif.
     */
    function quoteUsdcToIdrx(uint256 usdcAmountIn) public view returns (uint256 idrxOut) {
        return Math.mulDiv(usdcAmountIn, exchangeRateIdrxPerUsdc, USDC_UNIT);
    }

    /**
     * @notice Menghitung tagihan `USDC` (6 desimal, dibulatkan ke atas) untuk mencapai target tagihan `targetIdrxOut` (18 desimal).
     */
    function quoteIdrxToUsdcExactOut(uint256 targetIdrxOut) public view returns (uint256 usdcAmountRequired) {
        return Math.mulDiv(targetIdrxOut, USDC_UNIT, exchangeRateIdrxPerUsdc, Math.Rounding.Ceil);
    }

    /**
     * @notice Mengembalikan saldo cadangan likuiditas `IDRX` yang siap digunakan di router.
     */
    function availableIdrxReserve() public view returns (uint256) {
        return IDRX.balanceOf(address(this));
    }

    /**
     * @notice Menyuntikkan cadangan likuiditas `MockIDRX` ke dalam router untuk penyelesaian lintas mata uang.
     */
    function supplyIdrxLiquidity(uint256 amountIdrx) external nonReentrant {
        if (amountIdrx == 0) revert ZeroAmount();
        IDRX.safeTransferFrom(msg.sender, address(this), amountIdrx);
        emit IdrxLiquiditySupplied(msg.sender, amountIdrx, IDRX.balanceOf(address(this)));
    }

    /**
     * @notice Memperbarui kurs konversi deterministik `USDC -> IDRX` oleh pemegang `RATE_GOVERNOR_ROLE`.
     * @param newRateIdrxPerUsdc Nilai `IDRX` (18 desimal) untuk setiap `1 USDC` (`1e6` unit).
     */
    function setExchangeRate(uint256 newRateIdrxPerUsdc) external onlyRole(RATE_GOVERNOR_ROLE) {
        if (newRateIdrxPerUsdc == 0) revert InvalidExchangeRate();
        uint256 previous = exchangeRateIdrxPerUsdc;
        exchangeRateIdrxPerUsdc = newRateIdrxPerUsdc;
        emit ExchangeRateUpdated(previous, newRateIdrxPerUsdc, msg.sender);
    }

    /**
     * @notice Menarik cadangan token (`USDC` hasil penukaran atau kelebihan `IDRX`) oleh admin protokol.
     */
    function withdrawReserve(address token, address to, uint256 amount)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
        nonReentrant
    {
        if (token == address(0) || to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        IERC20(token).safeTransfer(to, amount);
        emit ReserveWithdrawn(token, to, amount);
    }

    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // =============================================================
    //                       INTERNAL EXECUTION
    // =============================================================

    function _swapAndSettleFrom(
        address payer,
        address merchant,
        uint256 usdcAmountIn,
        uint256 minIdrxOut,
        bytes32 qrisReferenceId
    ) private returns (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory outcome) {
        if (merchant == address(0)) revert ZeroAddress();
        if (usdcAmountIn == 0) revert ZeroAmount();

        // Verifikasi bahwa EOA merchant memiliki kode delegasi EIP-7702 aktif ke singleton MerchantAccount7702
        bytes memory expectedCode = abi.encodePacked(hex"ef0100", MERCHANT_ACCOUNT_IMPL);
        if (merchant.code.length != 23 || keccak256(merchant.code) != keccak256(expectedCode)) {
            revert MerchantNotDelegatedTo7702(merchant, MERCHANT_ACCOUNT_IMPL);
        }

        uint256 rate = exchangeRateIdrxPerUsdc;
        idrxOut = Math.mulDiv(usdcAmountIn, rate, USDC_UNIT);

        if (idrxOut < minIdrxOut) {
            revert SlippageExceeded(idrxOut, minIdrxOut);
        }

        uint256 reserve = IDRX.balanceOf(address(this));
        if (reserve < idrxOut) {
            revert InsufficientIdrxLiquidity(reserve, idrxOut);
        }

        // Effects sebelum Interactions (CEI Pattern)
        totalUsdcSwapped += usdcAmountIn;
        totalIdrxSettled += idrxOut;
        unchecked {
            crossCurrencySettlementCount += 1;
        }

        // 1. Tarik pembayaran USDC dari pelanggan/pembayar ke router
        USDC.safeTransferFrom(payer, address(this), usdcAmountIn);

        // 2. Kirim hasil konversi IDRX ke EOA merchant
        IDRX.safeTransfer(merchant, idrxOut);

        // 3. Eksekusi pembagian atomik 3 brankas (+ 15% auto-repay jika merchant memiliki utang aktif)
        outcome = MerchantAccount7702(payable(merchant)).executeSplitSettlement(idrxOut);

        emit CrossCurrencyQRISSettled(
            merchant,
            payer,
            qrisReferenceId,
            usdcAmountIn,
            idrxOut,
            rate,
            outcome.repaidAmount,
            outcome.taxAmount,
            outcome.savingsAmount + outcome.sweptToVaultAmount,
            outcome.operationalAmount
        );
    }
}
