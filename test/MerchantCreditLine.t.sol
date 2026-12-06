// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {MockIDRX} from "../src/MockIDRX.sol";
import {TaxEscrowVault} from "../src/TaxEscrowVault.sol";
import {IDRXSavingsVault} from "../src/IDRXSavingsVault.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";
import {MerchantCreditLine} from "../src/MerchantCreditLine.sol";
import {IMerchantCreditScoring} from "../src/interfaces/IMerchantCredit.sol";

/**
 * @title MerchantCreditLineTest
 * @notice Pengujian unit & fuzz Stage 5:
 *         (a) Dynamic OpEx Cap & Auto-Sweep ke `IDRXSavingsVault` (`sIDRX`) + Gasless EIP-712 Sweep Config
 *         (b) Perhitungan skor kredit arus kas on-chain (`0-1000`) & pencairan `MerchantCreditLine`
 *         (c) Pemotongan cicilan otomatis 15% (`1500 bps`) dari settlement QRIS hingga `activeDebtIDR == 0`
 */
contract MerchantCreditLineTest is Test {
    MockIDRX internal idrx;
    TaxEscrowVault internal taxVault;
    IDRXSavingsVault internal savingsVault;
    MerchantAccount7702 internal merchantImpl;
    MerchantCreditLine internal creditLine;

    address internal admin;
    address internal strategist;
    address internal relayer;
    address internal attacker;

    address internal merchant;
    uint256 internal merchantPk;

    uint256 internal constant INITIAL_POOL_LIQUIDITY = 25_000_000e18; // Rp 25.000.000

    function setUp() public {
        vm.warp(1_765_000_000);

        admin = makeAddr("merisAdmin");
        strategist = makeAddr("merisStrategist");
        relayer = makeAddr("merisRelayer");
        attacker = makeAddr("maliciousCaller");

        (merchant, merchantPk) = makeAddrAndKey("merchantTokoKelontong");

        idrx = new MockIDRX();
        taxVault = new TaxEscrowVault(address(idrx));
        savingsVault = new IDRXSavingsVault(idrx, admin, strategist);

        // Deploy singleton MerchantAccount7702 & MerchantCreditLine lalu hubungkan keduanya
        merchantImpl = new MerchantAccount7702(address(idrx), address(taxVault), address(savingsVault));
        creditLine = new MerchantCreditLine(address(idrx), address(merchantImpl), admin, relayer);
        merchantImpl.setProtocolCreditLine(address(creditLine));

        // Suntikkan likuiditas awal Rp 25.000.000 ke pool modal kerja
        idrx.mint(admin, INITIAL_POOL_LIQUIDITY);
        vm.startPrank(admin);
        idrx.approve(address(creditLine), INITIAL_POOL_LIQUIDITY);
        creditLine.supplyLiquidity(INITIAL_POOL_LIQUIDITY);
        vm.stopPrank();
    }

    // =============================================================
    //     1. DYNAMIC OPEX CAP & AUTO-SWEEP TO SAVINGS VAULT
    // =============================================================

    function test_DynamicOpExCap_AutoSweepsExcessIntoSavingsVault() public {
        _delegateAndInitMerchant();

        // Atur batas OpEx cair sebesar Rp 30.000 secara gasless via tanda tangan EIP-712
        uint256 cap = 30_000e18;
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sweepSig = _signSweepConfig(merchant, merchantPk, cap, true, 0, deadline);

        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).configureSweepWithSig(cap, true, deadline, sweepSig);

        (uint256 storedCap, bool sweepActive,,) = MerchantAccount7702(payable(merchant)).getSweepConfig();
        assertEq(storedCap, cap);
        assertTrue(sweepActive);

        // Pembayaran 1: Rp 100.000 -> OpEx 20% = Rp 20.000 (masih di bawah cap Rp 30.000 -> 0 di-sweep)
        idrx.mint(merchant, 100_000e18);
        vm.prank(relayer);
        MerchantAccount7702.SplitOutcome memory out1 =
            MerchantAccount7702(payable(merchant)).executeSplitSettlement(100_000e18);

        assertEq(out1.sweptToVaultAmount, 0, "Payment 1 should not sweep below cap");
        assertEq(out1.operationalAmount, 20_000e18);
        assertEq(idrx.balanceOf(merchant), 20_000e18);
        assertEq(savingsVault.convertToAssets(savingsVault.balanceOf(merchant)), 79_500e18);

        // Pembayaran 2: Rp 100.000 -> preExistingOpEx Rp 20.000 + Rp 20.000 = Rp 40.000 (> cap Rp 30.000)
        // Rp 10.000 mengisi OpEx hingga pas Rp 30.000; kelebihan Rp 10.000 di-sweep ke sIDRX Vault!
        idrx.mint(merchant, 100_000e18);
        vm.prank(relayer);
        MerchantAccount7702.SplitOutcome memory out2 =
            MerchantAccount7702(payable(merchant)).executeSplitSettlement(100_000e18);

        assertEq(out2.sweptToVaultAmount, 10_000e18, "Excess 10k above 30k cap must be swept");
        assertEq(out2.operationalAmount, 10_000e18);
        assertEq(idrx.balanceOf(merchant), 30_000e18, "Liquid EOA must be capped at 30k");
        assertEq(savingsVault.convertToAssets(savingsVault.balanceOf(merchant)), 79_500e18 + 89_500e18);

        // Pembayaran 3: Rp 100.000 -> preExistingOpEx sudah Rp 30.000 -> seluruh 20% (Rp 20.000) di-sweep!
        idrx.mint(merchant, 100_000e18);
        vm.prank(relayer);
        MerchantAccount7702.SplitOutcome memory out3 =
            MerchantAccount7702(payable(merchant)).executeSplitSettlement(100_000e18);

        assertEq(out3.sweptToVaultAmount, 20_000e18, "Full 20k OpEx slice must be swept when at cap");
        assertEq(out3.operationalAmount, 0);
        assertEq(idrx.balanceOf(merchant), 30_000e18, "Liquid EOA stays pinned at 30k cap");
        assertEq(
            savingsVault.convertToAssets(savingsVault.balanceOf(merchant)),
            79_500e18 + 89_500e18 + 99_500e18
        );
    }

    // =============================================================
    //     2. CASH-FLOW CREDIT SCORE & WORKING CAPITAL DRAW
    // =============================================================

    function test_CreditProfileScoring_AndUndercollateralizedDraw() public {
        // Sebelum ada arus kas QRIS, merchant belum memenuhi syarat pinjaman
        IMerchantCreditScoring.CreditProfile memory emptyProfile = merchantImpl.getCreditProfile(merchant);
        assertEq(emptyProfile.creditScore, 0);
        assertFalse(emptyProfile.eligible);

        vm.expectRevert(abi.encodeWithSelector(MerchantCreditLine.CreditScoreIneligible.selector, 0, 0));
        vm.prank(relayer);
        creditLine.drawCredit(merchant, 10_000e18);

        // Delegasi & jalankan settlement QRIS sebesar Rp 500.000
        _delegateAndInitMerchant();
        idrx.mint(merchant, 500_000e18);
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).executeSplitSettlement(500_000e18);

        // Verifikasi skor kredit & plafon 30% dari volume terverifikasi (Rp 150.000)
        IMerchantCreditScoring.CreditProfile memory profile = merchantImpl.getCreditProfile(merchant);
        assertEq(profile.totalVolumeIDR, 500_000e18);
        assertEq(profile.settlementCount, 1);
        assertEq(profile.totalTaxPaidIDR, 2_500e18);
        assertEq(profile.taxComplianceBps, 10_000);
        assertEq(profile.creditScore, 650, "Expected 150+150 volume + 50 count + 300 tax = 650");
        assertTrue(profile.eligible);
        assertEq(profile.maxCreditLimitIDR, 150_000e18);

        // Penarikan melebihi plafon Rp 150.000 wajib ditolak
        vm.expectRevert(
            abi.encodeWithSelector(MerchantCreditLine.CreditLimitExceeded.selector, 150_001e18, 150_000e18)
        );
        vm.prank(relayer);
        creditLine.drawCredit(merchant, 150_001e18);

        // Pihak tak berwenang tidak boleh memicu drawCredit atas nama merchant
        vm.expectRevert(abi.encodeWithSelector(MerchantCreditLine.UnauthorizedCreditCaller.selector, attacker, merchant));
        vm.prank(attacker);
        creditLine.drawCredit(merchant, 50_000e18);

        // Relayer mengeksekusi pencairan gasless sebesar Rp 100.000 -> dana mendarat di EOA merchant
        uint256 eoaBefore = idrx.balanceOf(merchant); // Rp 100.000 (20% dari 500k)
        vm.prank(relayer);
        uint256 newDebt = creditLine.drawCredit(merchant, 100_000e18);

        // Utang aktif = Rp 100.000 pokok + 2% biaya fasilitas ringan (Rp 2.000) = Rp 102.000
        assertEq(newDebt, 102_000e18);
        assertEq(creditLine.activeDebtIDR(merchant), 102_000e18);
        assertEq(idrx.balanceOf(merchant), eoaBefore + 100_000e18, "Borrowed principal must land in merchant EOA");
    }

    // =============================================================
    //     3. 15% AUTO-REPAYMENT FROM QRIS UNTIL DEBT IS ZERO
    // =============================================================

    function test_AutoRepayment15Percent_UntilDebtFullyCleared() public {
        _delegateAndInitMerchant();

        // Bangun histori omzet Rp 500.000 lalu tarik modal kerja Rp 100.000 (utang = Rp 102.000)
        idrx.mint(merchant, 500_000e18);
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).executeSplitSettlement(500_000e18);

        vm.prank(relayer);
        creditLine.drawCredit(merchant, 100_000e18);
        assertEq(creditLine.activeDebtIDR(merchant), 102_000e18);

        // 3x transaksi QRIS @ Rp 200.000 -> masing-masing memotong 15% = Rp 30.000 (total Rp 90.000 terbayar)
        for (uint256 i = 0; i < 3; ++i) {
            idrx.mint(merchant, 200_000e18);
            vm.prank(relayer);
            MerchantAccount7702.SplitOutcome memory stepOut =
                MerchantAccount7702(payable(merchant)).executeSplitSettlement(200_000e18);

            assertEq(stepOut.repaidAmount, 30_000e18, "15% of 200k = 30k repayment");
            // Sisa Rp 170.000 dibagi ke Pajak 0.5% (850), Tabungan 79.5% (135.150), OpEx 20% (34.000)
            assertEq(stepOut.taxAmount, 850e18);
            assertEq(stepOut.savingsAmount, 135_150e18);
            assertEq(stepOut.operationalAmount, 34_000e18);
        }

        // Sisa utang sekarang tinggal Rp 12.000
        assertEq(creditLine.activeDebtIDR(merchant), 12_000e18);

        // Transaksi ke-4 @ Rp 200.000 -> jatah 15% adalah Rp 30.000, tetapi dibatasi hanya sisa utang Rp 12.000!
        idrx.mint(merchant, 200_000e18);
        vm.prank(relayer);
        MerchantAccount7702.SplitOutcome memory finalPayoff =
            MerchantAccount7702(payable(merchant)).executeSplitSettlement(200_000e18);

        assertEq(finalPayoff.repaidAmount, 12_000e18, "Final deduction must cap at remaining 12k debt");
        assertEq(creditLine.activeDebtIDR(merchant), 0, "Active debt must reach 0");

        // Sisa Rp 188.000 dibagi normal (Pajak 940, Tabungan 149.460, OpEx 37.600)
        assertEq(finalPayoff.taxAmount, 940e18);
        assertEq(finalPayoff.savingsAmount, 149_460e18);
        assertEq(finalPayoff.operationalAmount, 37_600e18);

        // Transaksi ke-5 @ Rp 100.000 -> utang sudah 0, potongan cicilan otomatis kembali 0
        idrx.mint(merchant, 100_000e18);
        vm.prank(relayer);
        MerchantAccount7702.SplitOutcome memory postClear =
            MerchantAccount7702(payable(merchant)).executeSplitSettlement(100_000e18);
        assertEq(postClear.repaidAmount, 0);
    }

    // =============================================================
    //     4. FUZZ TEST: COMBINED AUTO-REPAY + AUTO-SWEEP PRECISION
    // =============================================================

    function testFuzz_CombinedAutoRepayAndSweepConservation(
        uint256 initialVolume,
        uint256 borrowRatioBps,
        uint256 opexCap,
        uint256 incomingPayment
    ) public {
        initialVolume = bound(initialVolume, 100_000e18, 10_000_000e18);
        borrowRatioBps = bound(borrowRatioBps, 500, 9_500); // 5% - 95% dari plafon kredit
        opexCap = bound(opexCap, 0, 500_000e18);
        incomingPayment = bound(incomingPayment, 1_000e18, 5_000_000e18);

        _delegateAndInitMerchant();

        // 1. Settlement awal untuk membentuk skor kredit
        idrx.mint(merchant, initialVolume);
        vm.prank(relayer);
        MerchantAccount7702(payable(merchant)).executeSplitSettlement(initialVolume);

        // 2. Merchant menarik sebagian plafon kredit & mengaktifkan auto-sweep
        IMerchantCreditScoring.CreditProfile memory profile = merchantImpl.getCreditProfile(merchant);
        assertTrue(profile.eligible);

        uint256 borrowAmount = Math.mulDiv(profile.maxCreditLimitIDR, borrowRatioBps, 10_000);
        vm.prank(relayer);
        creditLine.drawCredit(merchant, borrowAmount);

        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).configureSweep(opexCap, true);

        // 3. Settlement baru masuk saat utang aktif & auto-sweep aktif bersamaan
        uint256 preExistingOpEx = idrx.balanceOf(merchant);
        uint256 debtBefore = creditLine.activeDebtIDR(merchant);

        idrx.mint(merchant, incomingPayment);
        vm.prank(relayer);
        MerchantAccount7702.SplitOutcome memory out =
            MerchantAccount7702(payable(merchant)).executeSplitSettlement(incomingPayment);

        // Invarian 1: Konservasi nilai mutlak (0 wei bocor)
        assertEq(
            out.repaidAmount + out.taxAmount + out.savingsAmount + out.sweptToVaultAmount + out.operationalAmount,
            incomingPayment,
            "Fuzz: Stage 5 conservation of value violated"
        );

        // Invarian 2: Cicilan tepat min(debtBefore, 15% incomingPayment)
        uint256 expectedRepay = Math.min(debtBefore, Math.mulDiv(incomingPayment, 1_500, 10_000));
        assertEq(out.repaidAmount, expectedRepay, "Fuzz: auto-repay mismatch");
        assertEq(creditLine.activeDebtIDR(merchant), debtBefore - expectedRepay);

        // Invarian 3: Saldo EOA pasca-sweep tidak pernah melebihi max(preExistingOpEx, opexCap)
        uint256 ceiling = preExistingOpEx > opexCap ? preExistingOpEx : opexCap;
        assertLe(idrx.balanceOf(merchant), ceiling, "Fuzz: OpEx cap breached");
    }

    // =============================================================
    //                       INTERNAL HELPERS
    // =============================================================

    function _delegateAndInitMerchant() private {
        Vm.SignedDelegation memory signedDelegation = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(signedDelegation);
        vm.prank(merchant);
        MerchantAccount7702(payable(merchant)).initialize(relayer, 0);
    }

    function _signSweepConfig(
        address merchantEOA,
        uint256 pk,
        uint256 opexCapIDR,
        bool autoSweepEnabled,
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
                merchantImpl.SWEEP_CONFIGURATION_TYPEHASH(),
                merchantEOA,
                opexCapIDR,
                autoSweepEnabled,
                nonce,
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }
}
