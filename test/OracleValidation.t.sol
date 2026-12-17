// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {MockIDRX} from "../src/MockIDRX.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {MockUsdcIdrxOracle} from "../src/MockUsdcIdrxOracle.sol";
import {TaxEscrowVault} from "../src/TaxEscrowVault.sol";
import {IDRXSavingsVault} from "../src/IDRXSavingsVault.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";
import {KoraSwapRouter} from "../src/KoraSwapRouter.sol";

/// @notice Unit tests for `KoraSwapRouter` oracle staleness/sanity validation, FX circuit breaker, and 50 bps slippage floor.
contract OracleValidationTest is Test {
    MockIDRX internal idrx;
    MockUSDC internal usdc;
    MockUsdcIdrxOracle internal oracleFeed;
    TaxEscrowVault internal taxVault;
    IDRXSavingsVault internal savingsVault;
    MerchantAccount7702 internal merchantImpl;
    KoraSwapRouter internal swapRouter;

    address internal admin;
    address internal strategist;
    address internal tourist;
    uint256 internal touristPk;
    address internal merchant;
    uint256 internal merchantPk;

    uint8 internal constant ORACLE_DECIMALS = 8;
    int256 internal constant INITIAL_ORACLE_ANSWER = 16_000e8;
    uint256 internal constant INITIAL_RATE_18 = 16_000e18;
    uint256 internal constant INITIAL_ROUTER_RESERVE = 1_000_000_000e18;

    function setUp() public {
        vm.warp(1_766_500_000);

        admin = makeAddr("koraAdmin");
        strategist = makeAddr("koraStrategist");
        (tourist, touristPk) = makeAddrAndKey("touristPayer");
        (merchant, merchantPk) = makeAddrAndKey("merchantUmkm");

        idrx = new MockIDRX();
        usdc = new MockUSDC();
        oracleFeed = new MockUsdcIdrxOracle(ORACLE_DECIMALS, INITIAL_ORACLE_ANSWER);
        taxVault = new TaxEscrowVault(address(idrx));
        savingsVault = new IDRXSavingsVault(idrx, admin, strategist);

        merchantImpl = new MerchantAccount7702(address(idrx), address(taxVault), address(savingsVault));
        swapRouter = new KoraSwapRouter(address(usdc), address(idrx), address(merchantImpl), admin, INITIAL_RATE_18);

        merchantImpl.setProtocolSwapRouter(address(swapRouter));

        idrx.mint(admin, INITIAL_ROUTER_RESERVE);
        vm.startPrank(admin);
        swapRouter.setPriceOracle(address(oracleFeed));
        idrx.approve(address(swapRouter), INITIAL_ROUTER_RESERVE);
        swapRouter.supplyIdrxLiquidity(INITIAL_ROUTER_RESERVE);
        vm.stopPrank();

        Vm.SignedDelegation memory auth = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(auth);
        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).configureSweep(25_000e18, true);
    }

    function test_ConversionAndAutoSweepSucceeds_WhenOracleFreshAndAtExactOneHourBoundary() public {
        assertEq(swapRouter.MAX_ORACLE_STALENESS(), 1 hours);
        uint256 initialUpdatedAt = oracleFeed.latestUpdatedAt();

        vm.warp(initialUpdatedAt + 30 minutes);

        usdc.faucet(tourist, 20e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 20e6);

        (uint256 idrxOut1, MerchantAccount7702.SplitOutcome memory out1) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 160_000e18, keccak256("FRESH-30MIN"));

        assertEq(idrxOut1, 160_000e18);
        assertEq(out1.taxAmount, 800e18);
        assertEq(out1.savingsAmount, 127_200e18);
        assertEq(out1.sweptToVaultAmount, 7_000e18);
        assertEq(out1.operationalAmount, 25_000e18);

        vm.warp(initialUpdatedAt + 1 hours);

        (uint256 idrxOut2, MerchantAccount7702.SplitOutcome memory out2) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 160_000e18, keccak256("FRESH-EXACT-1H"));
        vm.stopPrank();

        assertEq(idrxOut2, 160_000e18);
        assertEq(out2.sweptToVaultAmount, 32_000e18, "Full 20% OpEx swept once merchant is at 25k OpEx cap");
        assertEq(out2.operationalAmount, 0);
        assertEq(idrx.balanceOf(merchant), 25_000e18);
    }

    function test_RevertWhen_OracleTimestampExceedsMaxStaleness() public {
        uint256 lastUpdated = oracleFeed.latestUpdatedAt();
        uint256 maxStaleness = swapRouter.MAX_ORACLE_STALENESS();

        vm.warp(lastUpdated + maxStaleness + 1);

        usdc.faucet(tourist, 10e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 10e6);

        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.StaleOraclePrice.selector, lastUpdated, maxStaleness));
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 160_000e18, keccak256("STALE-EXTERNAL-FEED"));

        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.StaleOraclePrice.selector, lastUpdated, maxStaleness));
        swapRouter.quoteUsdcToIdrx(10e6);
        vm.stopPrank();

        vm.prank(admin);
        swapRouter.setPriceOracle(address(0));

        uint256 internalUpdatedAt = swapRouter.exchangeRateUpdatedAt();
        vm.startPrank(tourist);
        vm.expectRevert(
            abi.encodeWithSelector(KoraSwapRouter.StaleOraclePrice.selector, internalUpdatedAt, maxStaleness)
        );
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 160_000e18, keccak256("STALE-INTERNAL-RATE"));
        vm.stopPrank();

        vm.prank(admin);
        swapRouter.setExchangeRate(16_200e18);

        vm.prank(tourist);
        (uint256 recoveredIdrxOut,) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 162_000e18, keccak256("REFRESHED-RATE"));
        assertEq(recoveredIdrxOut, 162_000e18);
    }

    function test_RevertWhen_OraclePriceIsZeroOrNegative() public {
        usdc.faucet(tourist, 10e6);
        vm.prank(tourist);
        usdc.approve(address(swapRouter), 10e6);

        oracleFeed.updateAnswer(0);

        vm.prank(tourist);
        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 0, keccak256("ZERO-ORACLE-PRICE"));

        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.quoteUsdcToIdrx(10e6);

        oracleFeed.updateAnswer(-16_000e8);

        vm.prank(tourist);
        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 0, keccak256("NEGATIVE-ORACLE-PRICE"));

        vm.prank(admin);
        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.setExchangeRate(0);
    }

    function test_FxFluctuationWithinOrExactFivePercent_ExecutesNormalSplitAndUpdatesAnchor() public {
        assertEq(swapRouter.MAX_FX_DEVIATION_BPS(), 500);
        assertEq(swapRouter.anchorExchangeRate(), 16_000e18);
        assertFalse(swapRouter.circuitBreakerTripped());

        usdc.faucet(tourist, 20e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 20e6);

        oracleFeed.updateAnswer(15_600e8);
        (uint256 idrxOut1, MerchantAccount7702.SplitOutcome memory out1) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 156_000e18, keccak256("FX-WITHIN-5PCT"));

        assertFalse(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), 15_600e18, "Anchor rate must auto-update after normal tx");
        assertEq(idrxOut1, 156_000e18);
        assertEq(out1.taxAmount, 780e18);
        assertEq(out1.savingsAmount, 124_020e18);
        assertEq(out1.sweptToVaultAmount, 6_200e18);
        assertEq(out1.operationalAmount, 25_000e18);
        assertEq(usdc.balanceOf(merchant), 0);

        oracleFeed.updateAnswer(16_380e8);
        (uint256 idrxOut2, MerchantAccount7702.SplitOutcome memory out2) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 163_800e18, keccak256("FX-EXACT-5PCT"));
        vm.stopPrank();

        assertFalse(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), 16_380e18, "Anchor rate must update at exact 5% boundary");
        assertEq(idrxOut2, 163_800e18);
        assertEq(out2.taxAmount, 819e18);
        assertEq(out2.savingsAmount, 130_221e18);
        assertEq(out2.sweptToVaultAmount, 32_760e18);
        assertEq(out2.operationalAmount, 0);
        assertEq(usdc.balanceOf(merchant), 0);
    }

    function test_FxSpikeAboveFivePercent_TriggersCircuitBreakerAndHoldsUsdcInMerchantOpEx() public {
        oracleFeed.updateAnswer(17_600e8);

        uint256 usdcIn = 15e6;
        usdc.faucet(tourist, usdcIn);

        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), usdcIn);

        vm.expectEmit(true, false, false, true, address(swapRouter));
        emit KoraSwapRouter.FxCircuitBreakerTriggered(merchant, 16_000e18, 17_600e18, 1_000, usdcIn);

        (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory out) =
            swapRouter.swapUsdcAndSettle(merchant, usdcIn, 240_000e18, keccak256("FX-SPIKE-10PCT"));
        vm.stopPrank();

        assertTrue(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), 16_000e18, "Anchor rate must not update when breaker trips");
        assertEq(idrxOut, 0);
        assertEq(out.taxAmount, 0);
        assertEq(out.savingsAmount, 0);
        assertEq(out.sweptToVaultAmount, 0);
        assertEq(out.operationalAmount, 0);

        assertEq(usdc.balanceOf(merchant), usdcIn, "Full USDC must land directly in merchant OpEx custody");
        assertEq(idrx.balanceOf(merchant), 0);
        assertEq(taxVault.merchantLockedBalance(merchant), 0);
        assertEq(savingsVault.balanceOf(merchant), 0);
        assertEq(swapRouter.availableIdrxReserve(), INITIAL_ROUTER_RESERVE);
    }

    function test_FxCrashAboveFivePercent_AndNormalConversionRestoredAfterResetCircuitBreaker() public {
        oracleFeed.updateAnswer(14_400e8);

        usdc.faucet(tourist, 35e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 35e6);

        vm.expectEmit(true, false, false, true, address(swapRouter));
        emit KoraSwapRouter.FxCircuitBreakerTriggered(merchant, 16_000e18, 14_400e18, 1_000, 10e6);

        (uint256 fallbackIdrxOut,) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 160_000e18, keccak256("FX-CRASH-10PCT"));
        assertEq(fallbackIdrxOut, 0);
        assertTrue(swapRouter.circuitBreakerTripped());
        assertEq(usdc.balanceOf(merchant), 10e6);

        oracleFeed.updateAnswer(16_000e8);
        vm.expectEmit(true, false, false, true, address(swapRouter));
        emit KoraSwapRouter.FxCircuitBreakerTriggered(merchant, 16_000e18, 16_000e18, 0, 5e6);

        swapRouter.swapUsdcAndSettle(merchant, 5e6, 80_000e18, keccak256("STILL-TRIPPED"));
        vm.stopPrank();
        assertEq(usdc.balanceOf(merchant), 15e6);

        vm.prank(tourist);
        vm.expectRevert();
        swapRouter.resetCircuitBreaker(14_500e18);

        oracleFeed.updateAnswer(14_500e8);
        vm.prank(admin);
        swapRouter.resetCircuitBreaker(14_500e18);

        assertFalse(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), 14_500e18);

        vm.prank(tourist);
        (uint256 normalIdrxOut, MerchantAccount7702.SplitOutcome memory recoveredOut) =
            swapRouter.swapUsdcAndSettle(merchant, 20e6, 290_000e18, keccak256("POST-RESET-NORMAL"));

        assertEq(normalIdrxOut, 290_000e18);
        assertEq(recoveredOut.taxAmount, 1_450e18);
        assertEq(recoveredOut.savingsAmount, 230_550e18);
        assertEq(recoveredOut.sweptToVaultAmount, 33_000e18);
        assertEq(recoveredOut.operationalAmount, 25_000e18);
        assertEq(idrx.balanceOf(merchant), 25_000e18);
        assertEq(usdc.balanceOf(merchant), 15e6, "Prior fallback USDC balance in merchant OpEx remains intact");
    }

    function test_DynamicSlippageGuard_SucceedsWithinOrAtExact50BpsFloor() public {
        assertEq(swapRouter.DEFAULT_MAX_SLIPPAGE_BPS(), 50);

        uint256 expectedFloor = 159_200e18;
        assertEq(swapRouter.computeOracleMinOut(10e6), expectedFloor);

        usdc.faucet(tourist, 20e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 20e6);

        (uint256 idrxOut1, MerchantAccount7702.SplitOutcome memory out1) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 159_600e18, keccak256("SLIPPAGE-25BPS-OK"));
        assertEq(idrxOut1, 160_000e18);
        assertEq(out1.taxAmount, 800e18);
        assertEq(out1.operationalAmount, 25_000e18);
        assertEq(out1.sweptToVaultAmount, 7_000e18);

        (uint256 idrxOut2, MerchantAccount7702.SplitOutcome memory out2) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, expectedFloor, keccak256("SLIPPAGE-EXACT-50BPS-OK"));
        vm.stopPrank();

        assertEq(idrxOut2, 160_000e18);
        assertEq(out2.sweptToVaultAmount, 32_000e18);
    }

    function test_RevertWhen_MinIdrxOutViolates50BpsOracleFloor() public {
        uint256 usdcIn = 10e6;
        uint256 requiredFloor = 159_200e18;

        usdc.faucet(tourist, usdcIn);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), usdcIn);

        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.SlippageFloorViolated.selector, requiredFloor, 0));
        swapRouter.swapUsdcAndSettle(merchant, usdcIn, 0, keccak256("SANDWICH-ZERO-MIN-OUT"));

        uint256 belowFloor = requiredFloor - 1;
        vm.expectRevert(
            abi.encodeWithSelector(KoraSwapRouter.SlippageFloorViolated.selector, requiredFloor, belowFloor)
        );
        swapRouter.swapUsdcAndSettle(merchant, usdcIn, belowFloor, keccak256("BELOW-50BPS-FLOOR"));
        vm.stopPrank();

        address relayer = makeAddr("maliciousRelayer");
        uint256 deadline = block.timestamp + 30 minutes;
        bytes32 permitTypehash =
            keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
        bytes32 structHash = keccak256(abi.encode(permitTypehash, tourist, address(swapRouter), usdcIn, 0, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(touristPk, digest);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.SlippageFloorViolated.selector, requiredFloor, 0));
        swapRouter.swapUsdcWithPermitAndSettle(
            tourist, merchant, usdcIn, 0, keccak256("RELAYER-ZERO-MIN-OUT"), deadline, v, r, s
        );
    }

    function test_GracefulOpExFallback_NotBlockedByIdrxSlippageChecksWhenCircuitBreakerActive() public {
        oracleFeed.updateAnswer(14_080e8);

        usdc.faucet(tourist, 20e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 20e6);

        vm.expectEmit(true, false, false, true, address(swapRouter));
        emit KoraSwapRouter.FxCircuitBreakerTriggered(merchant, 16_000e18, 14_080e18, 1_200, 10e6);

        (uint256 idrxOut1,) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 0, keccak256("FALLBACK-WITH-ZERO-MIN-OUT"));
        assertEq(idrxOut1, 0);
        assertTrue(swapRouter.circuitBreakerTripped());
        assertEq(usdc.balanceOf(merchant), 10e6);

        (uint256 idrxOut2,) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 500_000e18, keccak256("FALLBACK-WITH-HIGH-MIN-OUT"));
        vm.stopPrank();

        assertEq(idrxOut2, 0);
        assertEq(usdc.balanceOf(merchant), 20e6);
        assertEq(idrx.balanceOf(merchant), 0);
    }

    function testFuzz_OracleResilienceAndSlippageGuard(uint256 usdcAmount, int256 deviationBps, uint256 slippageBps)
        public
    {
        usdcAmount = bound(usdcAmount, 1e6, 100_000e6);
        deviationBps = bound(deviationBps, -2_000, 2_000);
        slippageBps = bound(slippageBps, 0, 100);

        uint256 extraReserve = 1_000_000_000e18;
        idrx.mint(admin, extraReserve);
        vm.startPrank(admin);
        idrx.approve(address(swapRouter), extraReserve);
        swapRouter.supplyIdrxLiquidity(extraReserve);
        vm.stopPrank();

        int256 newOracleAnswer = INITIAL_ORACLE_ANSWER + (INITIAL_ORACLE_ANSWER * deviationBps) / 10_000;
        uint256 newRate18 = uint256(newOracleAnswer) * 1e10;
        oracleFeed.updateAnswer(newOracleAnswer);

        usdc.faucet(tourist, usdcAmount);
        vm.prank(tourist);
        usdc.approve(address(swapRouter), usdcAmount);

        uint256 absDeviationBps = uint256(deviationBps < 0 ? -deviationBps : deviationBps);
        uint256 expectedIdrxOut = swapRouter.quoteUsdcToIdrx(usdcAmount);
        uint256 oracleMinOut = swapRouter.computeOracleMinOut(usdcAmount);
        uint256 minIdrxOut = Math.mulDiv(expectedIdrxOut, 10_000 - slippageBps, 10_000);
        bytes32 qrisRef = keccak256(abi.encode(usdcAmount, deviationBps, slippageBps));

        if (absDeviationBps > 500) {
            uint256 fallbackBefore = swapRouter.totalUsdcHeldInOpexFallback();
            uint256 merchantUsdcBefore = usdc.balanceOf(merchant);

            vm.prank(tourist);
            (uint256 idrxOut,) = swapRouter.swapUsdcAndSettle(merchant, usdcAmount, minIdrxOut, qrisRef);

            assertEq(idrxOut, 0);
            assertTrue(swapRouter.circuitBreakerTripped());
            assertEq(swapRouter.totalUsdcHeldInOpexFallback(), fallbackBefore + usdcAmount);
            assertEq(usdc.balanceOf(merchant), merchantUsdcBefore + usdcAmount);
            assertEq(swapRouter.anchorExchangeRate(), INITIAL_RATE_18);
            assertEq(idrx.balanceOf(merchant), 0);
            assertEq(taxVault.merchantLockedBalance(merchant), 0);
            assertEq(savingsVault.balanceOf(merchant), 0);
            return;
        }

        if (slippageBps > 50) {
            assertLt(minIdrxOut, oracleMinOut);
            vm.prank(tourist);
            vm.expectRevert(
                abi.encodeWithSelector(KoraSwapRouter.SlippageFloorViolated.selector, oracleMinOut, minIdrxOut)
            );
            swapRouter.swapUsdcAndSettle(merchant, usdcAmount, minIdrxOut, qrisRef);
            return;
        }

        vm.prank(tourist);
        (uint256 actualIdrxOut, MerchantAccount7702.SplitOutcome memory out) =
            swapRouter.swapUsdcAndSettle(merchant, usdcAmount, minIdrxOut, qrisRef);

        uint256 expectedTax = Math.mulDiv(expectedIdrxOut, 50, 10_000);
        uint256 expectedBaseSavings = Math.mulDiv(expectedIdrxOut, 7_950, 10_000);
        uint256 rawOperational = expectedIdrxOut - expectedTax - expectedBaseSavings;
        uint256 expectedSwept = rawOperational > 25_000e18 ? rawOperational - 25_000e18 : 0;
        uint256 expectedOperational = rawOperational - expectedSwept;
        uint256 expectedTotalSavings = expectedBaseSavings + expectedSwept;

        assertEq(actualIdrxOut, expectedIdrxOut);
        assertEq(out.taxAmount, expectedTax);
        assertEq(out.savingsAmount, expectedBaseSavings);
        assertEq(out.sweptToVaultAmount, expectedSwept);
        assertEq(out.operationalAmount, expectedOperational);
        assertEq(out.taxAmount + out.savingsAmount + out.sweptToVaultAmount + out.operationalAmount, expectedIdrxOut);
        assertEq(idrx.balanceOf(merchant), expectedOperational);
        assertEq(idrx.balanceOf(address(savingsVault)), expectedTotalSavings);
        assertEq(savingsVault.balanceOf(merchant), out.sharesMinted);
        assertGt(out.sharesMinted, 0);
        assertEq(taxVault.merchantLockedBalance(merchant), expectedTax);
        assertFalse(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), newRate18);
        assertEq(usdc.balanceOf(merchant), 0);
    }
}
