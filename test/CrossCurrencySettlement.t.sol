// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {MockIDRX} from "../src/MockIDRX.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {TaxEscrowVault} from "../src/TaxEscrowVault.sol";
import {IDRXSavingsVault} from "../src/IDRXSavingsVault.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";
import {MerchantCreditLine} from "../src/MerchantCreditLine.sol";
import {KoraSwapRouter} from "../src/KoraSwapRouter.sol";
import {IMerchantCreditScoring} from "../src/interfaces/IMerchantCredit.sol";

/**
 * @title CrossCurrencySettlementTest
 * @notice Pengujian unit, integrasi, dan fuzz Stage 7:
 *         1. Self-Service Multi-Merchant EIP-7702 Onboarding (0 ETH, tanpa whitelist manual)
 *         2. Atomic `USDC -> IDRX -> 3-Vault Split` (`20% OpEx / 79,5% sIDRX / 0,5% Tax Escrow`)
 *         3. Integrasi Cross-Currency `USDC` + `15% Auto-Repay` pinjaman aktif pada `MerchantCreditLine`
 *         4. Gasless Tourist EIP-2612 `permit`, Slippage Guard `minIdrxOut`, dan keamanan delegasi
 */
contract CrossCurrencySettlementTest is Test {
    MockIDRX internal idrx;
    MockUSDC internal usdc;
    TaxEscrowVault internal taxVault;
    IDRXSavingsVault internal savingsVault;
    MerchantAccount7702 internal merchantImpl;
    MerchantCreditLine internal creditLine;
    KoraSwapRouter internal swapRouter;

    address internal admin;
    address internal strategist;
    address internal relayer;
    address internal tourist;
    uint256 internal touristPk;

    address internal merchantBali;
    uint256 internal merchantBaliPk;

    address internal merchantJakarta;
    uint256 internal merchantJakartaPk;

    uint256 internal constant INITIAL_CREDIT_LIQUIDITY = 50_000_000e18; // Rp 50.000.000
    uint256 internal constant INITIAL_ROUTER_IDRX_RESERVE = 2_000_000_000e18; // Rp 2.000.000.000
    uint256 internal constant INITIAL_RATE = 16_000e18; // 1 USDC = 16.000 IDRX

    function setUp() public {
        vm.warp(1_766_000_000);

        admin = makeAddr("koraProtocolAdmin");
        strategist = makeAddr("koraStrategist");
        relayer = makeAddr("koraSponsorRelayer");

        (tourist, touristPk) = makeAddrAndKey("internationalTourist");
        (merchantBali, merchantBaliPk) = makeAddrAndKey("merchantCafeBali");
        (merchantJakarta, merchantJakartaPk) = makeAddrAndKey("merchantBatikJakarta");

        idrx = new MockIDRX();
        usdc = new MockUSDC();
        taxVault = new TaxEscrowVault(address(idrx));
        savingsVault = new IDRXSavingsVault(idrx, admin, strategist);

        // Deploy singleton MerchantAccount7702, MerchantCreditLine, & KoraSwapRouter lalu hubungkan
        merchantImpl = new MerchantAccount7702(address(idrx), address(taxVault), address(savingsVault));
        creditLine = new MerchantCreditLine(address(idrx), address(merchantImpl), admin, relayer);
        swapRouter = new KoraSwapRouter(address(usdc), address(idrx), address(merchantImpl), admin, INITIAL_RATE);

        merchantImpl.setProtocolCreditLine(address(creditLine));
        merchantImpl.setProtocolSwapRouter(address(swapRouter));

        // Seed likuiditas IDRX ke MerchantCreditLine dan KoraSwapRouter
        idrx.mint(admin, INITIAL_CREDIT_LIQUIDITY + INITIAL_ROUTER_IDRX_RESERVE);
        vm.startPrank(admin);
        idrx.approve(address(creditLine), INITIAL_CREDIT_LIQUIDITY);
        creditLine.supplyLiquidity(INITIAL_CREDIT_LIQUIDITY);

        idrx.approve(address(swapRouter), INITIAL_ROUTER_IDRX_RESERVE);
        swapRouter.supplyIdrxLiquidity(INITIAL_ROUTER_IDRX_RESERVE);
        vm.stopPrank();
    }

    // =============================================================
    //  1. SELF-SERVICE MULTI-MERCHANT 1-CLICK EIP-7702 ONBOARDING
    // =============================================================

    function test_SelfServiceMultiMerchantOnboarding_ZeroWhitelistAndZeroETH() public {
        assertEq(merchantBali.balance, 0, "Merchant Bali starts with 0 ETH");
        assertEq(merchantJakarta.balance, 0, "Merchant Jakarta starts with 0 ETH");

        // Merchant 1 (Bali): Hanya menandatangani otorisasi EIP-7702 Type 0x04 -> langsung aktif tanpa whitelist!
        Vm.SignedDelegation memory authBali = vm.signDelegation(address(merchantImpl), merchantBaliPk);
        vm.attachDelegation(authBali);
        vm.prank(relayer);
        MerchantAccount7702(payable(merchantBali)).activateSelfService();

        assertEq(MerchantAccount7702(payable(merchantBali)).owner(), merchantBali);

        // Merchant 2 (Jakarta): Onboarding 1-klik gasless dengan EIP-712 initializeWithSig + custom owner wallet
        address connectedWalletOwner = makeAddr("merchantConnectedMetaMask");
        Vm.SignedDelegation memory authJakarta = vm.signDelegation(address(merchantImpl), merchantJakartaPk);
        vm.attachDelegation(authJakarta);

        uint256 deadline = block.timestamp + 1 hours;
        bytes memory initSig =
            _signMerchantOnboarding(merchantJakarta, merchantJakartaPk, connectedWalletOwner, relayer, 0, 0, deadline);

        vm.prank(relayer);
        MerchantAccount7702(payable(merchantJakarta)).initializeWithSig(
            connectedWalletOwner, relayer, 0, deadline, initSig
        );

        assertEq(MerchantAccount7702(payable(merchantJakarta)).owner(), connectedWalletOwner);
        (address jakartaRelayer,, bool jakartaInit) = MerchantAccount7702(payable(merchantJakarta)).getRelayerConfig();
        assertEq(jakartaRelayer, relayer);
        assertTrue(jakartaInit);

        // Merchant 1 langsung dapat menerima settlement IDRX incoming maupun USDC cross-currency
        idrx.mint(relayer, 100_000e18);
        vm.startPrank(relayer);
        idrx.approve(merchantBali, 100_000e18);
        MerchantAccount7702.SplitOutcome memory outBali =
            MerchantAccount7702(payable(merchantBali)).settleIncomingIDRX(100_000e18, keccak256("INV-BALI-01"));
        vm.stopPrank();

        assertEq(outBali.taxAmount, 500e18);
        assertEq(outBali.savingsAmount, 79_500e18);
        assertEq(outBali.operationalAmount, 20_000e18);
        assertEq(idrx.balanceOf(merchantJakarta), 0, "Storage & balances between merchants must stay isolated");
    }

    // =============================================================
    //  2. ATOMIC USDC -> IDRX -> 3-POCKET TREASURY SPLIT
    // =============================================================

    function test_TouristPaysUSDC_AtomicConversionAndThreePocketSplit() public {
        assertEq(usdc.decimals(), 6, "MockUSDC must use 6 decimals");

        // Merchant Bali cukup mendelegasikan EIP-7702 Type 0x04 (bahkan sebelum transaksi apa pun!)
        Vm.SignedDelegation memory authBali = vm.signDelegation(address(merchantImpl), merchantBaliPk);
        vm.attachDelegation(authBali);

        // Turis mengambil 10 USDC dari faucet (10 * 1e6 = 10_000_000) -> setara Rp 160.000 pada kurs 16.000
        uint256 usdcPayment = 10e6;
        uint256 expectedIdrx = 160_000e18;
        usdc.faucet(tourist, usdcPayment);

        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), usdcPayment);
        (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory out) =
            swapRouter.swapUsdcAndSettle(merchantBali, usdcPayment, expectedIdrx, keccak256("QRIS-TOURIST-10USDC"));
        vm.stopPrank();

        // Verifikasi hasil konversi & split atomik 3 brankas:
        // 0.5% Pajak = Rp 800, 79.5% sIDRX = Rp 127.200, 20.0% OpEx = Rp 32.000
        assertEq(idrxOut, expectedIdrx);
        assertEq(out.repaidAmount, 0);
        assertEq(out.taxAmount, 800e18);
        assertEq(out.savingsAmount, 127_200e18);
        assertEq(out.operationalAmount, 32_000e18);

        assertEq(usdc.balanceOf(tourist), 0);
        assertEq(usdc.balanceOf(address(swapRouter)), usdcPayment);
        assertEq(taxVault.merchantLockedBalance(merchantBali), 800e18);
        assertEq(savingsVault.convertToAssets(savingsVault.balanceOf(merchantBali)), 127_200e18);
        assertEq(idrx.balanceOf(merchantBali), 32_000e18);
    }

    // =============================================================
    //  3. ATOMIC USDC -> IDRX -> 15% AUTO-REPAY + 3-VAULT SPLIT
    // =============================================================

    function test_CrossCurrencyUSDC_WithActiveLoanAutoRepay15Percent() public {
        Vm.SignedDelegation memory authBali = vm.signDelegation(address(merchantImpl), merchantBaliPk);
        vm.attachDelegation(authBali);

        // 1. Bangun histori arus kas dari pembayaran turis pertama: 31.25 USDC = Rp 500.000 IDRX
        uint256 firstUsdc = 31_250_000; // 31.25 USDC
        usdc.faucet(tourist, firstUsdc);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), firstUsdc);
        swapRouter.swapUsdcAndSettle(merchantBali, firstUsdc, 500_000e18, keccak256("QRIS-BALI-SEED"));
        vm.stopPrank();

        // Skor kredit otomatis naik menjadi 650 dengan plafon Rp 150.000 (30% dari Rp 500.000)
        IMerchantCreditScoring.CreditProfile memory profile = merchantImpl.getCreditProfile(merchantBali);
        assertEq(profile.creditScore, 650);
        assertTrue(profile.eligible);
        assertEq(profile.maxCreditLimitIDR, 150_000e18);

        // 2. Merchant mencairkan pinjaman modal kerja Rp 100.000 (utang aktif = Rp 102.000 termasuk fee 2%)
        vm.prank(relayer);
        uint256 debtAfterDraw = creditLine.drawCredit(merchantBali, 100_000e18);
        assertEq(debtAfterDraw, 102_000e18);

        // 3. Turis kedua membayar tagihan 12.5 USDC (= Rp 200.000 IDRX)
        uint256 secondUsdc = 12_500_000; // 12.50 USDC
        usdc.faucet(tourist, secondUsdc);

        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), secondUsdc);
        (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory out) =
            swapRouter.swapUsdcAndSettle(merchantBali, secondUsdc, 200_000e18, keccak256("QRIS-BALI-REPAY"));
        vm.stopPrank();

        // Verifikasi:
        // - Konversi: 12.5 USDC -> Rp 200.000 IDRX
        // - 15% Auto-Repay: Rp 30.000 langsung mengurangi activeDebtIDR menjadi Rp 72.000
        // - Sisa Rp 170.000 dibagi ke Pajak 0.5% (850), sIDRX 79.5% (135.150), OpEx 20% (34.000)
        assertEq(idrxOut, 200_000e18);
        assertEq(out.repaidAmount, 30_000e18, "15% auto-repay from USDC settlement mismatch");
        assertEq(creditLine.activeDebtIDR(merchantBali), 72_000e18, "Remaining debt must drop to 72k IDRX");
        assertEq(out.taxAmount, 850e18);
        assertEq(out.savingsAmount, 135_150e18);
        assertEq(out.operationalAmount, 34_000e18);
    }

    // =============================================================
    //  4. GASLESS EIP-2612 PERMIT, SLIPPAGE GUARD & SECURITY CHECKS
    // =============================================================

    function test_GaslessTouristPermit_AndSlippageAndDelegationGuards() public {
        // 1. EOA yang belum mendelegasikan EIP-7702 wajib ditolak sebelum dana terkirim
        address undelegatedMerchant = makeAddr("undelegatedStore");
        usdc.faucet(tourist, 10e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 10e6);
        vm.expectRevert(
            abi.encodeWithSelector(
                KoraSwapRouter.MerchantNotDelegatedTo7702.selector, undelegatedMerchant, address(merchantImpl)
            )
        );
        swapRouter.swapUsdcAndSettle(undelegatedMerchant, 10e6, 160_000e18, keccak256("FAIL-UNDELEGATED"));
        vm.stopPrank();

        // Delegasikan merchantBali
        Vm.SignedDelegation memory authBali = vm.signDelegation(address(merchantImpl), merchantBaliPk);
        vm.attachDelegation(authBali);

        // 2. Gasless Tourist EIP-2612 Permit: tagihan Rp 150.000 -> tepat 9.375 USDC (9_375_000 unit)
        uint256 exactUsdc = swapRouter.quoteIdrxToUsdcExactOut(150_000e18);
        assertEq(exactUsdc, 9_375_000);

        uint256 deadline = block.timestamp + 30 minutes;
        (uint8 v, bytes32 r, bytes32 s) = _signUsdcPermit(tourist, touristPk, address(swapRouter), exactUsdc, 0, deadline);

        vm.prank(relayer);
        (uint256 permitIdrxOut, MerchantAccount7702.SplitOutcome memory permitOut) = swapRouter
            .swapUsdcWithPermitAndSettle(
            tourist, merchantBali, exactUsdc, 150_000e18, keccak256("QRIS-GASLESS-PERMIT"), deadline, v, r, s
        );

        assertEq(permitIdrxOut, 150_000e18);
        assertEq(permitOut.taxAmount, 750e18);
        assertEq(permitOut.savingsAmount, 119_250e18);
        assertEq(permitOut.operationalAmount, 30_000e18);

        // 3. Slippage Guard: kurs berubah ke Rp 15.500/USDC -> minIdrxOut Rp 160.000 untuk 10 USDC wajib revert
        vm.prank(admin);
        swapRouter.setExchangeRate(15_500e18);

        usdc.faucet(tourist, 10e6);
        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), 10e6);
        vm.expectRevert(abi.encodeWithSelector(KoraSwapRouter.SlippageExceeded.selector, 155_000e18, 160_000e18));
        swapRouter.swapUsdcAndSettle(merchantBali, 10e6, 160_000e18, keccak256("SLIPPAGE-CHECK"));
        vm.stopPrank();
    }

    // =============================================================
    //  5. FUZZ TEST: CROSS-CURRENCY SWAP & SPLIT CONSERVATION
    // =============================================================

    function testFuzz_CrossCurrencySwapAndSplitConservation(uint256 usdcAmountIn, uint256 rateWholeIDR) public {
        usdcAmountIn = bound(usdcAmountIn, 1e6, 25_000e6); // $1 s.d. $25,000 USDC
        rateWholeIDR = bound(rateWholeIDR, 10_000, 25_000); // Rp 10.000 s.d. Rp 25.000 per USDC

        vm.startPrank(admin);
        swapRouter.setExchangeRate(rateWholeIDR * 1e18);
        swapRouter.resetCircuitBreaker(rateWholeIDR * 1e18);
        vm.stopPrank();

        Vm.SignedDelegation memory authBali = vm.signDelegation(address(merchantImpl), merchantBaliPk);
        vm.attachDelegation(authBali);

        usdc.faucet(tourist, usdcAmountIn);
        uint256 quotedIdrx = swapRouter.quoteUsdcToIdrx(usdcAmountIn);

        vm.startPrank(tourist);
        usdc.approve(address(swapRouter), usdcAmountIn);
        (uint256 idrxOut, MerchantAccount7702.SplitOutcome memory out) =
            swapRouter.swapUsdcAndSettle(merchantBali, usdcAmountIn, quotedIdrx, keccak256("FUZZ-CROSS-CURRENCY"));
        vm.stopPrank();

        assertEq(idrxOut, quotedIdrx, "Fuzz: quoted IDRX mismatch");
        assertEq(
            out.repaidAmount + out.taxAmount + out.savingsAmount + out.sweptToVaultAmount + out.operationalAmount,
            idrxOut,
            "Fuzz: strict conservation of value violated"
        );
    }

    // =============================================================
    //                       INTERNAL HELPERS
    // =============================================================

    function _signMerchantOnboarding(
        address merchantEOA,
        uint256 pk,
        address ownerAddr,
        address relayerAddr,
        uint64 expiry,
        uint256 nonce,
        uint256 deadline
    ) private view returns (bytes memory) {
        bytes32 domainSep = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("KoraMerchantAccount7702"),
                keccak256("1"),
                block.chainid,
                merchantEOA
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                merchantImpl.MERCHANT_ONBOARDING_TYPEHASH(),
                merchantEOA,
                ownerAddr,
                relayerAddr,
                expiry,
                nonce,
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signUsdcPermit(
        address ownerAddr,
        uint256 pk,
        address spender,
        uint256 value,
        uint256 nonce,
        uint256 deadline
    ) private view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 permitTypehash =
            keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
        bytes32 structHash = keccak256(abi.encode(permitTypehash, ownerAddr, spender, value, nonce, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        return vm.sign(pk, digest);
    }
}
