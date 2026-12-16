// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";

import {MockIDRX} from "../src/MockIDRX.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {MockUsdcIdrxOracle} from "../src/MockUsdcIdrxOracle.sol";
import {TaxEscrowVault} from "../src/TaxEscrowVault.sol";
import {IDRXSavingsVault} from "../src/IDRXSavingsVault.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";
import {KoraSwapRouter} from "../src/KoraSwapRouter.sol";

/**
 * @title OracleValidationTest
 * @notice Unit test ketahanan oracle kurs `USDC <-> IDRX` (Cicilan 1):
 *         1. Konversi & auto-sweep berhasil ketika harga oracle valid (> 0) dan masih segar (<= 1 jam).
 *         2. Transaksi revert dengan `StaleOraclePrice(updatedAt, MAX_ORACLE_STALENESS)` saat melewati 1 jam.
 *         3. Transaksi revert dengan `InvalidOraclePrice()` saat harga oracle bernilai `0` atau negatif.
 */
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

    uint8 internal constant ORACLE_DECIMALS = 8; // Standar Chainlink USD/IDR 8 desimal
    int256 internal constant INITIAL_ORACLE_ANSWER = 16_000e8; // 1 USDC = Rp 16.000 IDRX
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

        // Hubungkan feed oracle Chainlink-compatible & suntikkan likuiditas IDRX
        idrx.mint(admin, INITIAL_ROUTER_RESERVE);
        vm.startPrank(admin);
        swapRouter.setPriceOracle(address(oracleFeed));
        idrx.approve(address(swapRouter), INITIAL_ROUTER_RESERVE);
        swapRouter.supplyIdrxLiquidity(INITIAL_ROUTER_RESERVE);
        vm.stopPrank();

        // Delegasikan EOA merchant ke singleton MerchantAccount7702 & aktifkan auto-sweep OpEx cap Rp 25.000
        Vm.SignedDelegation memory auth = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(auth);
        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).configureSweep(25_000e18, true);
    }

    function test_ConversionAndAutoSweepSucceeds_WhenOracleFreshAndAtExactOneHourBoundary() public {
        assertEq(swapRouter.MAX_ORACLE_STALENESS(), 1 hours);
        uint256 initialUpdatedAt = oracleFeed.latestUpdatedAt();

        // 1. Segar (usia 30 menit < 1 jam): 10 USDC -> Rp 160.000 IDRX
        // Pajak 0.5% = Rp 800, Tabungan dasar 79.5% = Rp 127.200, OpEx awal 20% = Rp 32.000
        // Karena OpEx cap = Rp 25.000, kelebihan Rp 7.000 otomatis di-sweep ke IDRXSavingsVault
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

        // 2. Tepat di batas 1 jam (block.timestamp - updatedAt == MAX_ORACLE_STALENESS == 3600 detik): tetap valid!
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

        // Majukan waktu melewati batas MAX_ORACLE_STALENESS (1 jam + 1 detik)
        vm.warp(lastUpdated + maxStaleness + 1);

        usdc.faucet(tourist, 10e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 10e6);

        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.StaleOraclePrice.selector, lastUpdated, maxStaleness));
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 160_000e18, keccak256("STALE-EXTERNAL-FEED"));

        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.StaleOraclePrice.selector, lastUpdated, maxStaleness));
        swapRouter.quoteUsdcToIdrx(10e6);
        vm.stopPrank();

        // Uji juga mode kurs internal on-chain (priceOracle == address(0)) ketika kedaluwarsa > 1 jam
        vm.prank(admin);
        swapRouter.setPriceOracle(address(0));

        uint256 internalUpdatedAt = swapRouter.exchangeRateUpdatedAt();
        vm.startPrank(tourist);
        vm.expectRevert(
            abi.encodeWithSelector(KoraSwapRouter.StaleOraclePrice.selector, internalUpdatedAt, maxStaleness)
        );
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 160_000e18, keccak256("STALE-INTERNAL-RATE"));
        vm.stopPrank();

        // Setelah kurs diperbarui segar kembali, transaksi konversi langsung berhasil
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

        // 1. Harga oracle bernilai 0 -> wajib revert dengan InvalidOraclePrice()
        oracleFeed.updateAnswer(0);

        vm.prank(tourist);
        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 0, keccak256("ZERO-ORACLE-PRICE"));

        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.quoteUsdcToIdrx(10e6);

        // 2. Harga oracle bernilai negatif -> wajib revert dengan InvalidOraclePrice()
        oracleFeed.updateAnswer(-16_000e8);

        vm.prank(tourist);
        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.swapUsdcAndSettle(merchant, 10e6, 0, keccak256("NEGATIVE-ORACLE-PRICE"));

        // 3. Upaya mengeset kurs internal bernilai 0 juga wajib ditolak dengan InvalidOraclePrice()
        vm.prank(admin);
        vm.expectRevert(KoraSwapRouter.InvalidOraclePrice.selector);
        swapRouter.setExchangeRate(0);
    }

    // =============================================================
    //  CICILAN 2: FX VOLATILITY CIRCUIT BREAKER & OPEX FALLBACK
    // =============================================================

    function test_FxFluctuationWithinOrExactFivePercent_ExecutesNormalSplitAndUpdatesAnchor() public {
        assertEq(swapRouter.MAX_FX_DEVIATION_BPS(), 500);
        assertEq(swapRouter.anchorExchangeRate(), 16_000e18);
        assertFalse(swapRouter.circuitBreakerTripped());

        usdc.faucet(tourist, 20e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 20e6);

        // 1. Fluktuasi di bawah 5% (-2,5% dari 16.000 -> 15.600 = 250 bps <= 500 bps)
        oracleFeed.updateAnswer(15_600e8);
        (uint256 idrxOut1, MerchantAccount7702.SplitOutcome memory out1) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 156_000e18, keccak256("FX-WITHIN-5PCT"));

        assertFalse(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), 15_600e18, "Anchor rate must auto-update after normal tx");
        assertEq(idrxOut1, 156_000e18);
        assertEq(out1.taxAmount, 780e18); // 0.5%
        assertEq(out1.savingsAmount, 124_020e18); // 79.5%
        assertEq(out1.sweptToVaultAmount, 6_200e18); // 31.200 OpEx - 25.000 cap
        assertEq(out1.operationalAmount, 25_000e18);
        assertEq(usdc.balanceOf(merchant), 0);

        // 2. Fluktuasi tepat 5,00% (+5,00% dari anchor baru 15.600 -> 16.380 = 500 bps == MAX_FX_DEVIATION_BPS)
        oracleFeed.updateAnswer(16_380e8);
        (uint256 idrxOut2, MerchantAccount7702.SplitOutcome memory out2) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 163_800e18, keccak256("FX-EXACT-5PCT"));
        vm.stopPrank();

        assertFalse(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), 16_380e18, "Anchor rate must update at exact 5% boundary");
        assertEq(idrxOut2, 163_800e18);
        assertEq(out2.taxAmount, 819e18);
        assertEq(out2.savingsAmount, 130_221e18);
        assertEq(out2.sweptToVaultAmount, 32_760e18); // OpEx sudah di cap 25.000, seluruh 20% di-sweep
        assertEq(out2.operationalAmount, 0);
        assertEq(usdc.balanceOf(merchant), 0);
    }

    function test_FxSpikeAboveFivePercent_TriggersCircuitBreakerAndHoldsUsdcInMerchantOpEx() public {
        // Lonjakan kurs +10% (16.000 -> 17.600 = 1.000 bps > 500 bps)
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

        // Pembayaran TIDAK revert, konversi & auto-sweep dilewati, USDC utuh masuk ke saldo OpEx merchant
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
        // 1. Kejatuhan kurs -10% (16.000 -> 14.400 = 1.000 bps > 500 bps)
        // Meski pembayar menyertakan minIdrxOut 160.000 IDRX (ekspektasi pra-crash), pembayaran tetap tidak revert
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

        // 2. Selama circuitBreakerTripped == true (sebelum di-reset), transaksi berikutnya tetap masuk ke fallback OpEx
        oracleFeed.updateAnswer(16_000e8);
        vm.expectEmit(true, false, false, true, address(swapRouter));
        emit KoraSwapRouter.FxCircuitBreakerTriggered(merchant, 16_000e18, 16_000e18, 0, 5e6);

        swapRouter.swapUsdcAndSettle(merchant, 5e6, 80_000e18, keccak256("STILL-TRIPPED"));
        vm.stopPrank();
        assertEq(usdc.balanceOf(merchant), 15e6);

        // 3. Pihak tidak berwenang dilarang me-reset circuit breaker
        vm.prank(tourist);
        vm.expectRevert();
        swapRouter.resetCircuitBreaker(14_500e18);

        // 4. Operator/Admin memanggil resetCircuitBreaker ke ekuilibrium pasar baru (Rp 14.500/USDC)
        oracleFeed.updateAnswer(14_500e8);
        vm.prank(admin);
        swapRouter.resetCircuitBreaker(14_500e18);

        assertFalse(swapRouter.circuitBreakerTripped());
        assertEq(swapRouter.anchorExchangeRate(), 14_500e18);

        // 5. Pembayaran 20 USDC berikutnya kembali menjalankan konversi USDC -> IDRX + 3-way split + auto-sweep normal
        // 20 USDC * 14.500 = Rp 290.000 IDRX -> Pajak 1.450, Tabungan dasar 230.550, OpEx awal 58.000 (cap 25.000 -> sweep 33.000)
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

    // =============================================================
    //  CICILAN 3: ORACLE-ANCHORED DYNAMIC SLIPPAGE GUARD (50 BPS)
    // =============================================================

    function test_DynamicSlippageGuard_SucceedsWithinOrAtExact50BpsFloor() public {
        assertEq(swapRouter.DEFAULT_MAX_SLIPPAGE_BPS(), 50);

        // Kuotasi teoretis 10 USDC @ Rp 16.000 = Rp 160.000; lantai 99,50% (50 bps) = Rp 159.200
        uint256 expectedFloor = 159_200e18;
        assertEq(swapRouter.computeOracleMinOut(10e6), expectedFloor);

        usdc.faucet(tourist, 20e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 20e6);

        // 1. Toleransi 25 bps (< 50 bps): minIdrxOut = Rp 159.600 -> berhasil
        (uint256 idrxOut1, MerchantAccount7702.SplitOutcome memory out1) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 159_600e18, keccak256("SLIPPAGE-25BPS-OK"));
        assertEq(idrxOut1, 160_000e18);
        assertEq(out1.taxAmount, 800e18);
        assertEq(out1.operationalAmount, 25_000e18);
        assertEq(out1.sweptToVaultAmount, 7_000e18);

        // 2. Tepat di lantai batas 50 bps (99,50%): minIdrxOut = Rp 159.200 -> tetap berhasil
        (uint256 idrxOut2, MerchantAccount7702.SplitOutcome memory out2) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, expectedFloor, keccak256("SLIPPAGE-EXACT-50BPS-OK"));
        vm.stopPrank();

        assertEq(idrxOut2, 160_000e18);
        assertEq(out2.sweptToVaultAmount, 32_000e18);
    }

    function test_RevertWhen_MinIdrxOutViolates50BpsOracleFloor() public {
        uint256 usdcIn = 10e6;
        uint256 requiredFloor = 159_200e18; // 99.50% dari Rp 160.000

        usdc.faucet(tourist, usdcIn);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), usdcIn);

        // 1. minIdrxOut = 0 (vektor sandwich attack) -> wajib ditolak dengan SlippageFloorViolated
        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.SlippageFloorViolated.selector, requiredFloor, 0));
        swapRouter.swapUsdcAndSettle(merchant, usdcIn, 0, keccak256("SANDWICH-ZERO-MIN-OUT"));

        // 2. minIdrxOut selisih > 0,50% (1 wei di bawah lantai 159.200 IDRX) -> wajib ditolak dengan SlippageFloorViolated
        uint256 belowFloor = requiredFloor - 1;
        vm.expectRevert(
            abi.encodeWithSelector(KoraSwapRouter.SlippageFloorViolated.selector, requiredFloor, belowFloor)
        );
        swapRouter.swapUsdcAndSettle(merchant, usdcIn, belowFloor, keccak256("BELOW-50BPS-FLOOR"));
        vm.stopPrank();

        // 3. Jalur gasless relayer (swapUsdcWithPermitAndSettle) dengan minIdrxOut = 0 juga wajib ditolak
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
        // Picu volatilitas ekstrem -12% (16.000 -> 14.080 = 1.200 bps > 500 bps)
        oracleFeed.updateAnswer(14_080e8);

        usdc.faucet(tourist, 20e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 20e6);

        // 1. Meski minIdrxOut = 0 dikirim saat circuit breaker terpicu, fallback USDC tetap jalan tanpa SlippageFloorViolated
        vm.expectEmit(true, false, false, true, address(swapRouter));
        emit KoraSwapRouter.FxCircuitBreakerTriggered(merchant, 16_000e18, 14_080e18, 1_200, 10e6);

        (uint256 idrxOut1,) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 0, keccak256("FALLBACK-WITH-ZERO-MIN-OUT"));
        assertEq(idrxOut1, 0);
        assertTrue(swapRouter.circuitBreakerTripped());
        assertEq(usdc.balanceOf(merchant), 10e6);

        // 2. Meski minIdrxOut sangat tinggi dikirim saat circuitBreakerTripped == true, fallback tetap jalan tanpa SlippageExceeded
        (uint256 idrxOut2,) =
            swapRouter.swapUsdcAndSettle(merchant, 10e6, 500_000e18, keccak256("FALLBACK-WITH-HIGH-MIN-OUT"));
        vm.stopPrank();

        assertEq(idrxOut2, 0);
        assertEq(usdc.balanceOf(merchant), 20e6);
        assertEq(idrx.balanceOf(merchant), 0);
    }
}
