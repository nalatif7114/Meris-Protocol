// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {MockIDRX} from "../src/MockIDRX.sol";
import {TaxEscrowVault} from "../src/TaxEscrowVault.sol";
import {IDRXSavingsVault} from "../src/IDRXSavingsVault.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";

/**
 * @title EIP7702MerchantSplitTest
 * @notice Suite pengujian end-to-end, security access-control, dan fuzzing presisi untuk Meris Protocol.
 * @dev Memanfaatkan cheatcode EIP-7702 Foundry (`vm.signDelegation` dan `vm.attachDelegation`)
 *      pada target EVM `prague`.
 */
contract EIP7702MerchantSplitTest is Test {
    MockIDRX internal idrx;
    TaxEscrowVault internal taxVault;
    IDRXSavingsVault internal savingsVault;
    MerchantAccount7702 internal merchantImpl;

    address internal admin;
    address internal strategist;
    address internal relayer;
    address internal supplier;
    address internal taxOfficeWallet;
    address internal attacker;

    address internal merchant;
    uint256 internal merchantPk;

    uint256 internal constant SAMPLE_QRIS_PAYMENT = 100_000e18; // Rp 100.000 dalam 18 desimal

    function setUp() public {
        vm.warp(1_765_000_000);

        admin = makeAddr("merisProtocolAdmin");
        strategist = makeAddr("merisYieldStrategist");
        relayer = makeAddr("merisSessionKeyRelayer");
        supplier = makeAddr("umkmSupplier");
        taxOfficeWallet = makeAddr("merchantTaxSettlementWallet");
        attacker = makeAddr("maliciousActor");

        (merchant, merchantPk) = makeAddrAndKey("merchantWarungKopi");

        idrx = new MockIDRX();
        taxVault = new TaxEscrowVault(address(idrx));
        savingsVault = new IDRXSavingsVault(idrx, admin, strategist);
        merchantImpl = new MerchantAccount7702(address(idrx), address(taxVault), address(savingsVault));
    }

    // =============================================================
    //        1. CORE FLOW: EIP-7702 DELEGATION & 3-POCKET SPLIT
    // =============================================================

    function test_EIP7702MerchantReceive100k_AndRelayerExecutesAutoSplit() public {
        Vm.SignedDelegation memory signedDelegation = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(signedDelegation);
        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).initialize(relayer, 0);

        bytes memory expectedDelegationCode = abi.encodePacked(hex"ef0100", address(merchantImpl));
        assertEq(merchant.code, expectedDelegationCode, "EIP-7702 delegation designator mismatch");

        idrx.simulateQRISSettlement(merchant, SAMPLE_QRIS_PAYMENT, keccak256("QRIS-RRN-202612050001"));
        assertEq(idrx.balanceOf(merchant), SAMPLE_QRIS_PAYMENT);

        uint256 expectedTax = 500e18; // 0,5% dari 100.000
        uint256 expectedSavings = 79_500e18; // 79,5% dari 100.000
        uint256 expectedOperational = 20_000e18; // 20,0% dari 100.000

        vm.expectEmit(true, false, false, true, address(taxVault));
        emit TaxEscrowVault.TaxAccrued(merchant, expectedTax, block.timestamp + 30 days);

        vm.prank(relayer);
        (uint256 taxOut, uint256 savingsOut, uint256 operationalOut, uint256 sharesMinted) =
            MerchantAccount7702(payable(merchant)).executeAutoSplit(SAMPLE_QRIS_PAYMENT);

        assertEq(taxOut, expectedTax, "Tax return mismatch");
        assertEq(savingsOut, expectedSavings, "Savings return mismatch");
        assertEq(operationalOut, expectedOperational, "Operational return mismatch");
        assertGt(sharesMinted, 0, "Vault shares must be minted");

        assertEq(taxVault.merchantLockedBalance(merchant), expectedTax, "Merchant locked tax balance mismatch");
        assertEq(idrx.balanceOf(address(taxVault)), expectedTax, "TaxVault physical IDRX balance mismatch");

        uint256 merchantShares = savingsVault.balanceOf(merchant);
        assertEq(merchantShares, sharesMinted, "Merchant share balance mismatch");
        assertEq(savingsVault.convertToAssets(merchantShares), expectedSavings, "Merchant underlying savings mismatch");
        assertEq(idrx.balanceOf(address(savingsVault)), expectedSavings, "SavingsVault physical IDRX mismatch");

        assertEq(idrx.balanceOf(merchant), expectedOperational, "Merchant liquid operational IDRX mismatch");

        assertEq(idrx.allowance(merchant, address(taxVault)), 0, "Residual taxVault allowance must be 0");
        assertEq(idrx.allowance(merchant, address(savingsVault)), 0, "Residual savingsVault allowance must be 0");
    }

    function test_SingleTxGaslessOnboarding_RelayerAttachesDelegationAndSplits() public {
        (address zeroGasMerchant, uint256 zeroGasPk) = makeAddrAndKey("merchantZeroETH");
        assertEq(zeroGasMerchant.balance, 0, "Merchant starts with 0 ETH");
        assertEq(zeroGasMerchant.code.length, 0, "Merchant starts as pure EOA");

        idrx.mint(zeroGasMerchant, SAMPLE_QRIS_PAYMENT);

        Vm.SignedDelegation memory signedDelegation = vm.signDelegation(address(merchantImpl), zeroGasPk);

        uint256 deadline = block.timestamp + 1 hours;
        bytes memory merchantSig = _signSessionAuthorization(zeroGasMerchant, zeroGasPk, relayer, 0, 0, deadline);

        vm.attachDelegation(signedDelegation);
        vm.prank(relayer);
        MerchantAccount7702(payable(zeroGasMerchant)).initializeAndAutoSplitWithSig(
            SAMPLE_QRIS_PAYMENT, relayer, 0, deadline, merchantSig
        );

        assertEq(taxVault.merchantLockedBalance(zeroGasMerchant), 500e18);
        assertEq(savingsVault.convertToAssets(savingsVault.balanceOf(zeroGasMerchant)), 79_500e18);
        assertEq(idrx.balanceOf(zeroGasMerchant), 20_000e18);
    }

    // =============================================================
    //      2. SECURITY & ACCESS CONTROL: RELAYER RESTRICTIONS
    // =============================================================

    function test_RevertWhen_RelayerTriesToWithdrawOperational() public {
        _setupDelegatedMerchantWith100kSplit();

        vm.expectRevert(abi.encodeWithSelector(MerchantAccount7702.UnauthorizedNotOwner.selector, relayer));
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).withdrawOperational(relayer, 20_000e18);

        vm.expectRevert(abi.encodeWithSelector(MerchantAccount7702.UnauthorizedNotOwner.selector, attacker));
        vm.prank(attacker);
        MerchantAccount7702(payable(merchant)).withdrawOperational(attacker, 1e18);

        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).withdrawOperational(supplier, 5_000e18);

        assertEq(idrx.balanceOf(supplier), 5_000e18);
        assertEq(idrx.balanceOf(merchant), 15_000e18);
    }

    function test_RevertWhen_RelayerAttemptsPrivilegeEscalation() public {
        _setupDelegatedMerchantWith100kSplit();
        vm.deal(merchant, 1 ether);

        vm.expectRevert(abi.encodeWithSelector(MerchantAccount7702.UnauthorizedNotOwner.selector, relayer));
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).transferOwnership(relayer);

        vm.expectRevert(abi.encodeWithSelector(MerchantAccount7702.UnauthorizedNotOwner.selector, relayer));
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).setAuthorizedRelayer(attacker, 0);

        vm.expectRevert(abi.encodeWithSelector(MerchantAccount7702.UnauthorizedNotOwner.selector, relayer));
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).revokeRelayer();

        vm.expectRevert(abi.encodeWithSelector(MerchantAccount7702.UnauthorizedNotOwner.selector, relayer));
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).withdrawNativeETH(payable(relayer), 0.5 ether);

        idrx.mint(merchant, 10_000e18);
        vm.expectRevert(abi.encodeWithSelector(MerchantAccount7702.UnauthorizedSplitExecutor.selector, attacker));
        vm.prank(attacker);
        MerchantAccount7702(payable(merchant)).executeAutoSplit(10_000e18);
    }

    function test_RevertWhen_RelayerSessionExpired_OrDirectImplCalled() public {
        uint64 expiry = uint64(block.timestamp + 7 days);

        Vm.SignedDelegation memory signedDelegation = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(signedDelegation);
        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).initialize(relayer, expiry);

        idrx.mint(merchant, SAMPLE_QRIS_PAYMENT);

        vm.warp(expiry + 1);

        vm.expectRevert(
            abi.encodeWithSelector(MerchantAccount7702.RelayerSessionExpired.selector, expiry, block.timestamp)
        );
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).executeAutoSplit(SAMPLE_QRIS_PAYMENT);

        vm.expectRevert(MerchantAccount7702.DirectImplementationCallForbidden.selector);
        vm.prank(attacker);
        merchantImpl.initialize(attacker, 0);
    }

    // =============================================================
    //     3. ERC-7201 STORAGE ISOLATION & VAULT MECHANICS TESTS
    // =============================================================

    function test_ERC7201NamespacedStorage_ZeroSlotCollision() public {
        bytes32 computedSlot =
            keccak256(abi.encode(uint256(keccak256("kora.payfi.storage.MerchantAccount7702")) - 1))
                & ~bytes32(uint256(0xff));
        assertEq(merchantImpl.ERC7201_STORAGE_SLOT(), computedSlot, "ERC-7201 slot constant mismatch");

        _setupDelegatedMerchantWith100kSplit();

        for (uint256 slot = 0; slot <= 10; ++slot) {
            assertEq(vm.load(merchant, bytes32(slot)), bytes32(0), "Root storage slot polluted!");
        }

        bytes32 namespacedSlot0 = vm.load(merchant, computedSlot);
        assertTrue(namespacedSlot0 != bytes32(0), "ERC-7201 slot +0 should contain packed owner & init flag");
    }

    function test_TaxEscrow_MonthlyTimeLock_AndAntiLockReset() public {
        _setupDelegatedMerchantWith100kSplit();

        // Ambil jadwal unlock asli siklus 0 langsung dari storage TaxEscrowVault
        (, uint64 initialStart, uint64 initialUnlock, bool settledBefore) = taxVault.taxCycles(merchant, 0);
        assertFalse(settledBefore);

        vm.prank(merchant);
        taxVault.setTaxSettlementWallet(taxOfficeWallet);

        // Transaksi kedua di hari ke-15 tidak boleh menggeser unlockTimestamp
        vm.warp(uint256(initialStart) + 15 days);
        idrx.mint(merchant, SAMPLE_QRIS_PAYMENT);
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).executeAutoSplit(SAMPLE_QRIS_PAYMENT);

        (, , uint64 unlockAfterSecondTx, ) = taxVault.taxCycles(merchant, 0);
        assertEq(unlockAfterSecondTx, initialUnlock, "Second tx must not reset unlockTimestamp");
        assertEq(taxVault.merchantLockedBalance(merchant), 1_000e18);

        // 1 detik sebelum jadwal buka kunci -> masih terkunci (harus revert)
        uint256 oneSecBefore = uint256(initialUnlock) - 1;
        vm.warp(oneSecBefore);
        bytes memory expectedErr = abi.encodeWithSelector(
            TaxEscrowVault.TaxStillLocked.selector,
            uint256(initialUnlock),
            oneSecBefore
        );
        vm.expectRevert(expectedErr);
        vm.prank(merchant);
        taxVault.settleTax(merchant, 0);

        // Tepat pada jadwal buka kunci -> terbuka dan dana cair ke taxOfficeWallet
        vm.warp(uint256(initialUnlock));
        vm.prank(merchant);
        uint256 settled = taxVault.settleTax(merchant, 0);

        assertEq(settled, 1_000e18);
        assertEq(idrx.balanceOf(taxOfficeWallet), 1_000e18);
    }

    function test_SavingsVault_DailyYieldDistribution() public {
        _setupDelegatedMerchantWith100kSplit();

        uint256 dailyYield = 795e18;
        idrx.mint(strategist, dailyYield);

        vm.startPrank(strategist);
        idrx.approve(address(savingsVault), dailyYield);
        savingsVault.distributeYield(dailyYield);
        vm.stopPrank();

        uint256 merchantShares = savingsVault.balanceOf(merchant);
        uint256 redeemableAssets = savingsVault.convertToAssets(merchantShares);
        assertApproxEqAbs(redeemableAssets, 80_295e18, 1, "Yield accrual mismatch");

        uint256 liquidBefore = idrx.balanceOf(merchant);
        vm.prank(merchant);
        uint256 redeemed = savingsVault.redeem(merchantShares, merchant, merchant);

        assertApproxEqAbs(redeemed, 80_295e18, 1);
        assertEq(idrx.balanceOf(merchant), liquidBefore + redeemed);
    }

    // =============================================================
    //             4. FUZZ TEST: AUTO-SPLIT PRECISION
    // =============================================================

    function testFuzz_AutoSplitPrecision(uint256 rawAmount) public {
        uint256 amount = bound(rawAmount, merchantImpl.MIN_SPLIT_AMOUNT(), 1_000_000_000_000e18);

        Vm.SignedDelegation memory signedDelegation = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(signedDelegation);
        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).initialize(relayer, 0);

        idrx.mint(merchant, amount);

        vm.prank(relayer);
        (uint256 taxOut, uint256 savingsOut, uint256 operationalOut,) =
            MerchantAccount7702(payable(merchant)).executeAutoSplit(amount);

        uint256 expectedTax = Math.mulDiv(amount, 50, 10_000);
        uint256 expectedSavings = Math.mulDiv(amount, 7_950, 10_000);
        uint256 minTheoreticalOperational = Math.mulDiv(amount, 2_000, 10_000);

        assertEq(taxOut, expectedTax, "Fuzz: tax calculation mismatch");
        assertEq(savingsOut, expectedSavings, "Fuzz: savings calculation mismatch");
        assertEq(taxVault.merchantLockedBalance(merchant), expectedTax, "Fuzz: tax vault balance mismatch");

        uint256 merchantVaultAssets = savingsVault.convertToAssets(savingsVault.balanceOf(merchant));
        assertEq(merchantVaultAssets, expectedSavings, "Fuzz: ERC-4626 share-to-asset precision loss");

        uint256 liquidBalance = idrx.balanceOf(merchant);
        assertEq(liquidBalance, operationalOut, "Fuzz: EOA liquid balance mismatch");
        assertGe(liquidBalance, minTheoreticalOperational, "Fuzz: operational below 20% floor");
        assertLe(liquidBalance - minTheoreticalOperational, 2, "Fuzz: rounding dust exceeded 2 wei");

        assertEq(
            taxVault.merchantLockedBalance(merchant) + merchantVaultAssets + liquidBalance,
            amount,
            "Fuzz: strict conservation of value violated"
        );
    }

    // =============================================================
    //                       INTERNAL HELPERS
    // =============================================================

    function _setupDelegatedMerchantWith100kSplit() private {
        Vm.SignedDelegation memory signedDelegation = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(signedDelegation);
        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).initialize(relayer, 0);

        idrx.mint(merchant, SAMPLE_QRIS_PAYMENT);

        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).executeAutoSplit(SAMPLE_QRIS_PAYMENT);
    }

    function _signSessionAuthorization(
        address merchantEOA,
        uint256 pk,
        address authorizedRelayer,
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
                merchantImpl.SESSION_AUTHORIZATION_TYPEHASH(),
                merchantEOA,
                authorizedRelayer,
                expiry,
                nonce,
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }
}