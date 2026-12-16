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

/// @notice Cross-currency settlement router converting 6-decimal `USDC` into 18-decimal `IDRX` and triggering
///         atomic EIP-7702 3-vault split settlement on `MerchantAccount7702`.
/// @dev Security invariants:
///      1. Decimal scaling (`6 -> 18`): `idrxOut = mulDiv(usdcAmountIn, validatedRate18, 1e6)`.
///      2. EIP-7702 verification: requires `merchant.code == 0xef0100 || MERCHANT_ACCOUNT_IMPL` (23 bytes).
///      3. Oracle resilience: enforces `price > 0` and `block.timestamp - updatedAt <= MAX_ORACLE_STALENESS`.
///      4. FX circuit breaker (`> 500 bps` deviation): falls back without reverting by routing incoming `USDC`
///         directly to `merchant` OpEx custody.
///      5. Two-layer slippage guard: enforces a `99.50%` (`50 bps`) oracle floor against `minIdrxOut = 0` MEV.
contract KoraSwapRouter is AccessControl, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    bytes32 public constant RATE_GOVERNOR_ROLE = keccak256("RATE_GOVERNOR_ROLE");
    uint256 public constant USDC_UNIT = 1e6;
    uint256 public constant DEFAULT_EXCHANGE_RATE = 16_000e18;
    uint256 public constant MAX_ORACLE_STALENESS = 1 hours;
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MAX_FX_DEVIATION_BPS = 500;
    uint256 public constant DEFAULT_MAX_SLIPPAGE_BPS = 50;

    IERC20 public immutable USDC;
    IERC20 public immutable IDRX;
    address public immutable MERCHANT_ACCOUNT_IMPL;

    /// @notice Active on-chain fallback rate in 18-decimal `IDRX` wei per `1e6` (`1.0`) `USDC`.
    uint256 public exchangeRateIdrxPerUsdc;
    uint256 public exchangeRateUpdatedAt;
    IPriceFeedOracle public priceOracle;

    uint256 public anchorExchangeRate;
    bool public circuitBreakerTripped;
    uint256 public totalUsdcHeldInOpexFallback;

    uint256 public totalUsdcSwapped;
    uint256 public totalIdrxSettled;
    uint256 public crossCurrencySettlementCount;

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

    /// @param usdc_ 6-decimal `MockUSDC` token address.
    /// @param idrx_ 18-decimal `MockIDRX` token address.
    /// @param merchantAccountImpl_ Verified `MerchantAccount7702` singleton implementation.
    /// @param admin_ Address granted `DEFAULT_ADMIN_ROLE` and `RATE_GOVERNOR_ROLE`.
    /// @param initialRateIdrxPerUsdc_ Initial 18-decimal `IDRX` rate per `1 USDC` (`0` uses `DEFAULT_EXCHANGE_RATE`).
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

    /// @notice Pulls `usdcAmountIn` from `msg.sender`, converts to `IDRX` (or routes `USDC` to merchant OpEx if the
    ///         FX circuit breaker is active), and settles atomically into `merchant`'s EIP-7702 vaults.
    /// @param merchant EIP-7702 delegated merchant EOA.
    /// @param usdcAmountIn Incoming `USDC` amount (6 decimals).
    /// @param minIdrxOut Minimum acceptable `IDRX` output (18 decimals; must meet the 99.50% oracle floor).
    /// @param qrisReferenceId Unique QRIS invoice reference hash.
    /// @return idrxOut Converted `IDRX` settled (`0` when routed via Graceful OpEx Fallback).
    /// @return outcome Vault split breakdown (`0` fields when routed via Graceful OpEx Fallback).
    function swapUsdcAndSettle(
        address merchant,
        uint256 usdcAmountIn,
        uint256 minIdrxOut,
        bytes32 qrisReferenceId
    ) external whenNotPaused nonReentrant returns (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory outcome) {
        return _swapAndSettleFrom(msg.sender, merchant, usdcAmountIn, minIdrxOut, qrisReferenceId);
    }

    /// @notice Gasless EIP-2612 `permit` variant of `swapUsdcAndSettle` broadcast by a relayer on behalf of `payer`.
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

        // Front-run resilient permit: proceed using existing allowance if the permit was already pre-submitted.
        try IERC20Permit(address(USDC)).permit(payer, address(this), usdcAmountIn, deadline, v, r, s) {} catch {}

        return _swapAndSettleFrom(payer, merchant, usdcAmountIn, minIdrxOut, qrisReferenceId);
    }

    /// @notice Returns the validated 18-decimal `IDRX` exchange rate per `1 USDC`.
    function getValidatedRate() external view returns (uint256 validatedRateIdrxPerUsdc) {
        return _getValidatedRate();
    }

    /// @notice Quotes 18-decimal `IDRX` output for `usdcAmountIn` (6 decimals) at the validated oracle rate.
    function quoteUsdcToIdrx(uint256 usdcAmountIn) public view returns (uint256 idrxOut) {
        uint256 rate = _getValidatedRate();
        return Math.mulDiv(usdcAmountIn, rate, USDC_UNIT);
    }

    /// @notice Returns the `99.50%` (`DEFAULT_MAX_SLIPPAGE_BPS`) minimum allowed `minIdrxOut` for `usdcAmountIn`.
    function computeOracleMinOut(uint256 usdcAmountIn) external view returns (uint256 minRequiredIdrxOut) {
        return _computeOracleMinOut(usdcAmountIn, _getValidatedRate());
    }

    /// @notice Quotes the exact 6-decimal `USDC` input (rounded up) required to produce `targetIdrxOut` (18 decimals).
    function quoteIdrxToUsdcExactOut(uint256 targetIdrxOut) public view returns (uint256 usdcAmountRequired) {
        uint256 rate = _getValidatedRate();
        return Math.mulDiv(targetIdrxOut, USDC_UNIT, rate, Math.Rounding.Ceil);
    }

    /// @notice Returns the `IDRX` liquidity reserve currently available in the router.
    function availableIdrxReserve() public view returns (uint256) {
        return IDRX.balanceOf(address(this));
    }

    /// @notice Supplies `amountIdrx` of `IDRX` liquidity into the router reserve.
    function supplyIdrxLiquidity(uint256 amountIdrx) external nonReentrant {
        if (amountIdrx == 0) revert ZeroAmount();
        IDRX.safeTransferFrom(msg.sender, address(this), amountIdrx);
        emit IdrxLiquiditySupplied(msg.sender, amountIdrx, IDRX.balanceOf(address(this)));
    }

    /// @notice Updates the internal fallback `USDC -> IDRX` rate (18 decimals per `1e6` `USDC`).
    function setExchangeRate(uint256 newRateIdrxPerUsdc) external onlyRole(RATE_GOVERNOR_ROLE) {
        if (newRateIdrxPerUsdc == 0 || newRateIdrxPerUsdc > uint256(type(int256).max)) revert InvalidOraclePrice();
        uint256 previous = exchangeRateIdrxPerUsdc;
        exchangeRateIdrxPerUsdc = newRateIdrxPerUsdc;
        exchangeRateUpdatedAt = block.timestamp;
        emit ExchangeRateUpdated(previous, newRateIdrxPerUsdc, msg.sender);
    }

    /// @notice Sets or clears the external Chainlink-compatible oracle feed (`address(0)` falls back to internal rate).
    function setPriceOracle(address newPriceOracle) external onlyRole(RATE_GOVERNOR_ROLE) {
        address previous = address(priceOracle);
        priceOracle = IPriceFeedOracle(newPriceOracle);
        emit PriceOracleUpdated(previous, newPriceOracle, msg.sender);
    }

    /// @notice Resets the FX circuit breaker with a new validated `newAnchorRate` once market volatility subsides.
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

    /// @notice Withdraws `amount` of reserve `token` (`USDC` or excess `IDRX`) to `to`.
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

    function _swapAndSettleFrom(
        address payer,
        address merchant,
        uint256 usdcAmountIn,
        uint256 minIdrxOut,
        bytes32 qrisReferenceId
    ) private returns (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory outcome) {
        if (merchant == address(0)) revert ZeroAddress();
        if (usdcAmountIn == 0) revert ZeroAmount();

        // Require active EIP-7702 delegation designator `0xef0100 || MERCHANT_ACCOUNT_IMPL` (23 bytes).
        bytes memory expectedCode = abi.encodePacked(hex"ef0100", MERCHANT_ACCOUNT_IMPL);
        if (merchant.code.length != 23 || keccak256(merchant.code) != keccak256(expectedCode)) {
            revert MerchantNotDelegatedTo7702(merchant, MERCHANT_ACCOUNT_IMPL);
        }

        uint256 rate = _getValidatedRate();
        uint256 currentAnchor = anchorExchangeRate;
        uint256 deviationBps = _calculateDeviationBps(currentAnchor, rate);

        // Graceful OpEx Fallback: preserve incoming customer payment directly in merchant USDC custody on >5% FX swing.
        if (circuitBreakerTripped || deviationBps > MAX_FX_DEVIATION_BPS) {
            if (!circuitBreakerTripped) {
                circuitBreakerTripped = true;
            }
            totalUsdcHeldInOpexFallback += usdcAmountIn;

            USDC.safeTransferFrom(payer, merchant, usdcAmountIn);

            emit FxCircuitBreakerTriggered(merchant, currentAnchor, rate, deviationBps, usdcAmountIn);
            return (0, outcome);
        }

        // Two-layer dynamic slippage guard: enforce 99.50% oracle floor and caller's effectiveMinOut.
        uint256 oracleMinOut = _computeOracleMinOut(usdcAmountIn, rate);
        if (minIdrxOut < oracleMinOut) {
            revert SlippageFloorViolated(oracleMinOut, minIdrxOut);
        }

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

        anchorExchangeRate = rate;
        totalUsdcSwapped += usdcAmountIn;
        totalIdrxSettled += idrxOut;
        unchecked {
            crossCurrencySettlementCount += 1;
        }

        USDC.safeTransferFrom(payer, address(this), usdcAmountIn);
        IDRX.safeTransfer(merchant, idrxOut);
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

    /// @dev Validates `price > 0` and `block.timestamp - updatedAt <= MAX_ORACLE_STALENESS`, normalizing to 18 decimals.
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

    /// @dev Applies `99.50%` (`BPS_DENOMINATOR - DEFAULT_MAX_SLIPPAGE_BPS`) floor to `6 -> 18` decimal oracle output.
    function _computeOracleMinOut(uint256 usdcAmount, uint256 validatedRate)
        internal
        pure
        returns (uint256 oracleMinIdrxOut)
    {
        uint256 theoreticalIdrxOut = Math.mulDiv(usdcAmount, validatedRate, USDC_UNIT);
        return Math.mulDiv(theoreticalIdrxOut, BPS_DENOMINATOR - DEFAULT_MAX_SLIPPAGE_BPS, BPS_DENOMINATOR);
    }

    /// @dev Rounds upward so any deviation strictly exceeding `MAX_FX_DEVIATION_BPS` (`500 bps`) trips the breaker.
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
