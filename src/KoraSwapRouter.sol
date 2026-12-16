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
import {IPriceFeedOracle} from "./interfaces/IPriceFeedOracle.sol";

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

    /// @notice Batas maksimum usia pembaruan harga oracle sebelum kurs ditolak sebagai basi (`1 hours` = 3.600 detik).
    uint256 public constant MAX_ORACLE_STALENESS = 1 hours;

    /// @notice Penyebut basis poin (`100,00% = 10.000 bps`).
    uint256 public constant BPS_DENOMINATOR = 10_000;

    /// @notice Toleransi deviasi kurs maksimum (`5,00% = 500 bps`) terhadap `anchorExchangeRate` sebelum circuit breaker aktif.
    uint256 public constant MAX_FX_DEVIATION_BPS = 500;

    /// @notice Toleransi slippage maksimum (`0,50% = 50 bps`) dari kuotasi kurs oracle tervalidasi (lantai keamanan `99,50%`).
    uint256 public constant DEFAULT_MAX_SLIPPAGE_BPS = 50;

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

    /// @notice Timestamp pembaruan terakhir kurs internal on-chain (`exchangeRateIdrxPerUsdc`).
    uint256 public exchangeRateUpdatedAt;

    /// @notice Kontrak oracle harga eksternal opsional kompatibel Chainlink (`address(0)` = gunakan kurs internal).
    IPriceFeedOracle public priceOracle;

    /// @notice Kurs jangkar terakhir yang tervalidasi dalam batas volatilitas normal (18 desimal IDRX per 1 USDC).
    uint256 public anchorExchangeRate;

    /// @notice Status apakah FX circuit breaker sedang aktif akibat lonjakan/kejatuhan kurs > `MAX_FX_DEVIATION_BPS`.
    bool public circuitBreakerTripped;

    /// @notice Akumulasi historis `USDC` (6 desimal) yang dialihkan langsung ke kustodi OpEx merchant saat fallback aktif.
    uint256 public totalUsdcHeldInOpexFallback;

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

    event PriceOracleUpdated(address indexed previousOracle, address indexed newOracle, address indexed governor);

    event FxCircuitBreakerTriggered(
        address indexed merchant,
        uint256 anchorRate,
        uint256 currentRate,
        uint256 deviationBps,
        uint256 usdcHeldInOpex
    );

    event FxCircuitBreakerReset(uint256 previousAnchorRate, uint256 newAnchorRate, address indexed operator);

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
    error InvalidOraclePrice();
    error StaleOraclePrice(uint256 updatedAt, uint256 maxStaleness);
    error TokenPairIdentical();
    error MerchantNotDelegatedTo7702(address merchant, address expectedImplementation);
    error SlippageFloorViolated(uint256 minRequiredIdrxOut, uint256 providedOrActualIdrxOut);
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
        exchangeRateUpdatedAt = block.timestamp;
        anchorExchangeRate = rate;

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
     * @notice Mengembalikan kurs konversi `USDC -> IDRX` (18 desimal) yang telah lolos uji validitas dan kesegaran oracle.
     */
    function getValidatedRate() external view returns (uint256 validatedRateIdrxPerUsdc) {
        return _getValidatedRate();
    }

    /**
     * @notice Menghitung nominal `IDRX` (18 desimal) untuk input `usdcAmountIn` (6 desimal) pada kurs tervalidasi.
     */
    function quoteUsdcToIdrx(uint256 usdcAmountIn) public view returns (uint256 idrxOut) {
        uint256 rate = _getValidatedRate();
        return Math.mulDiv(usdcAmountIn, rate, USDC_UNIT);
    }

    /**
     * @notice Menghitung lantai keamanan minimum `minIdrxOut` (`99,50%` dari kuotasi oracle tervalidasi) untuk `usdcAmountIn`.
     */
    function computeOracleMinOut(uint256 usdcAmountIn) external view returns (uint256 minRequiredIdrxOut) {
        return _computeOracleMinOut(usdcAmountIn, _getValidatedRate());
    }

    /**
     * @notice Menghitung tagihan `USDC` (6 desimal, dibulatkan ke atas) untuk mencapai target tagihan `targetIdrxOut` (18 desimal).
     */
    function quoteIdrxToUsdcExactOut(uint256 targetIdrxOut) public view returns (uint256 usdcAmountRequired) {
        uint256 rate = _getValidatedRate();
        return Math.mulDiv(targetIdrxOut, USDC_UNIT, rate, Math.Rounding.Ceil);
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
        if (newRateIdrxPerUsdc == 0 || newRateIdrxPerUsdc > uint256(type(int256).max)) revert InvalidOraclePrice();
        uint256 previous = exchangeRateIdrxPerUsdc;
        exchangeRateIdrxPerUsdc = newRateIdrxPerUsdc;
        exchangeRateUpdatedAt = block.timestamp;
        emit ExchangeRateUpdated(previous, newRateIdrxPerUsdc, msg.sender);
    }

    /**
     * @notice Mengatur atau mencabut kontrak oracle harga eksternal kompatibel Chainlink oleh `RATE_GOVERNOR_ROLE`.
     * @param newPriceOracle Alamat kontrak `IPriceFeedOracle` (`address(0)` untuk menggunakan kurs internal).
     */
    function setPriceOracle(address newPriceOracle) external onlyRole(RATE_GOVERNOR_ROLE) {
        address previous = address(priceOracle);
        priceOracle = IPriceFeedOracle(newPriceOracle);
        emit PriceOracleUpdated(previous, newPriceOracle, msg.sender);
    }

    /**
     * @notice Memulihkan FX circuit breaker ke mode konversi normal dengan menetapkan `anchorExchangeRate` baru
     *         setelah volatilitas kurs mereda.
     * @dev Dapat dipanggil oleh pemegang `RATE_GOVERNOR_ROLE` (operator) maupun `DEFAULT_ADMIN_ROLE` (owner).
     * @param newAnchorRate Kurs jangkar baru dalam 18 desimal IDRX per 1 USDC (`> 0`).
     */
    function resetCircuitBreaker(uint256 newAnchorRate) external {
        if (!hasRole(RATE_GOVERNOR_ROLE, msg.sender) && !hasRole(DEFAULT_ADMIN_ROLE, msg.sender)) {
            revert AccessControlUnauthorizedAccount(msg.sender, RATE_GOVERNOR_ROLE);
        }
        if (newAnchorRate == 0 || newAnchorRate > uint256(type(int256).max)) {
            revert InvalidOraclePrice();
        }
        uint256 previousAnchor = anchorExchangeRate;
        anchorExchangeRate = newAnchorRate;
        circuitBreakerTripped = false;
        emit FxCircuitBreakerReset(previousAnchor, newAnchorRate, msg.sender);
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

        uint256 rate = _getValidatedRate();
        uint256 currentAnchor = anchorExchangeRate;
        uint256 deviationBps = _calculateDeviationBps(currentAnchor, rate);

        // Graceful OpEx Fallback: jangan tolak pembayaran pelanggan saat volatilitas ekstrem (> 5%) atau breaker aktif
        if (circuitBreakerTripped || deviationBps > MAX_FX_DEVIATION_BPS) {
            if (!circuitBreakerTripped) {
                circuitBreakerTripped = true;
            }
            totalUsdcHeldInOpexFallback += usdcAmountIn;

            USDC.safeTransferFrom(payer, merchant, usdcAmountIn);

            emit FxCircuitBreakerTriggered(merchant, currentAnchor, rate, deviationBps, usdcAmountIn);
            return (0, outcome);
        }

        // Dynamic Slippage Guard (2 Lapis):
        // 1. Cegah relayer/pemanggil menyetel minIdrxOut di bawah lantai oracle 99,50% (mis. minIdrxOut = 0)
        uint256 oracleMinOut = _computeOracleMinOut(usdcAmountIn, rate);
        if (minIdrxOut < oracleMinOut) {
            revert SlippageFloorViolated(oracleMinOut, minIdrxOut);
        }

        // 2. Pastikan output konversi aktual memenuhi effectiveMinOut = max(minIdrxOut, oracleMinOut)
        uint256 effectiveMinOut = minIdrxOut > oracleMinOut ? minIdrxOut : oracleMinOut;
        idrxOut = Math.mulDiv(usdcAmountIn, rate, USDC_UNIT);

        if (idrxOut < oracleMinOut) {
            revert SlippageFloorViolated(oracleMinOut, idrxOut);
        }
        if (idrxOut < effectiveMinOut) {
            revert SlippageExceeded(idrxOut, effectiveMinOut);
        }

        uint256 reserve = IDRX.balanceOf(address(this));
        if (reserve < idrxOut) {
            revert InsufficientIdrxLiquidity(reserve, idrxOut);
        }

        // Effects sebelum Interactions (CEI Pattern)
        anchorExchangeRate = rate;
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

    /**
     * @notice Mengambil dan memvalidasi kurs oracle `USDC -> IDRX` (dinormalisasi ke 18 desimal IDRX per 1 USDC).
     * @dev Memeriksa:
     *      1. Harga oracle wajib `> 0` (revert `InvalidOraclePrice()` jika `<= 0`).
     *      2. Kesegaran data wajib memenuhi `block.timestamp - updatedAt <= MAX_ORACLE_STALENESS`
     *         (revert `StaleOraclePrice(updatedAt, MAX_ORACLE_STALENESS)` jika kedaluwarsa).
     */
    function _getValidatedRate() internal view returns (uint256 validatedRateIdrxPerUsdc) {
        int256 rawPrice;
        uint256 updatedAt;
        uint8 feedDecimals;

        IPriceFeedOracle oracle = priceOracle;
        if (address(oracle) != address(0)) {
            (uint80 roundId, int256 answer,, uint256 feedUpdatedAt, uint80 answeredInRound) = oracle.latestRoundData();
            if (answer <= 0) {
                revert InvalidOraclePrice();
            }
            if (
                feedUpdatedAt == 0 || answeredInRound < roundId || feedUpdatedAt > block.timestamp
                    || block.timestamp - feedUpdatedAt > MAX_ORACLE_STALENESS
            ) {
                revert StaleOraclePrice(feedUpdatedAt, MAX_ORACLE_STALENESS);
            }
            rawPrice = answer;
            updatedAt = feedUpdatedAt;
            feedDecimals = oracle.decimals();
        } else {
            uint256 storedRate = exchangeRateIdrxPerUsdc;
            if (storedRate == 0 || storedRate > uint256(type(int256).max)) {
                revert InvalidOraclePrice();
            }
            rawPrice = int256(storedRate);
            updatedAt = exchangeRateUpdatedAt;
            if (updatedAt == 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > MAX_ORACLE_STALENESS) {
                revert StaleOraclePrice(updatedAt, MAX_ORACLE_STALENESS);
            }
            feedDecimals = 18;
        }

        if (feedDecimals > 38) {
            revert InvalidOraclePrice();
        }

        uint256 unsignedPrice = uint256(rawPrice);
        if (feedDecimals == 18) {
            validatedRateIdrxPerUsdc = unsignedPrice;
        } else if (feedDecimals < 18) {
            validatedRateIdrxPerUsdc = unsignedPrice * (10 ** (18 - feedDecimals));
        } else {
            validatedRateIdrxPerUsdc = unsignedPrice / (10 ** (feedDecimals - 18));
            if (validatedRateIdrxPerUsdc == 0) {
                revert InvalidOraclePrice();
            }
        }
    }

    /**
     * @notice Menghitung lantai minimum `IDRX` (`99,50%` dari output teoretis kurs oracle tervalidasi).
     */
    function _computeOracleMinOut(uint256 usdcAmount, uint256 validatedRate)
        internal
        pure
        returns (uint256 oracleMinIdrxOut)
    {
        uint256 theoreticalIdrxOut = Math.mulDiv(usdcAmount, validatedRate, USDC_UNIT);
        return Math.mulDiv(theoreticalIdrxOut, BPS_DENOMINATOR - DEFAULT_MAX_SLIPPAGE_BPS, BPS_DENOMINATOR);
    }

    /**
     * @notice Menghitung besarnya deviasi kurs dalam basis poin (dibulatkan ke atas agar deviasi > 5,00% sekecil apa pun tertangkap).
     */
    function _calculateDeviationBps(uint256 anchorRate, uint256 currentRate)
        internal
        pure
        returns (uint256 deviationBps)
    {
        if (anchorRate == 0 || anchorRate == currentRate) {
            return 0;
        }
        uint256 diff = currentRate > anchorRate ? currentRate - anchorRate : anchorRate - currentRate;
        return Math.mulDiv(diff, BPS_DENOMINATOR, anchorRate, Math.Rounding.Ceil);
    }
}
