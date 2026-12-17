// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";

import {MockIDRX} from "../src/MockIDRX.sol";
import {TaxEscrowVault} from "../src/TaxEscrowVault.sol";
import {IDRXSavingsVault} from "../src/IDRXSavingsVault.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";
import {IMerchantCreditLine, IMerchantCreditScoring} from "../src/interfaces/IMerchantCredit.sol";

/// @notice Unit tests verifying ERC-7201 namespaced storage isolation and getter accuracy for `MerchantAccount7702`.
contract ERC7201StorageTest is Test {
    MockIDRX internal idrx;
    TaxEscrowVault internal taxVault;
    IDRXSavingsVault internal savingsVault;
    MerchantAccount7702 internal merchantImpl;

    address internal admin;
    address internal strategist;
    address internal payer;
    address internal relayer;
    address internal merchant;
    uint256 internal merchantPk;

    bytes32 internal constant EXPECTED_STORAGE_LOCATION =
        0xc73f0202155b75c00eff342c9787ac9442656455cf8c5fa340f23a360bc89e00;

    function setUp() public {
        vm.warp(1_766_500_000);

        admin = makeAddr("koraAdmin");
        strategist = makeAddr("koraStrategist");
        payer = makeAddr("qrisPayer");
        relayer = makeAddr("koraRelayer");
        (merchant, merchantPk) = makeAddrAndKey("merchantUmkm");

        idrx = new MockIDRX();
        taxVault = new TaxEscrowVault(address(idrx));
        savingsVault = new IDRXSavingsVault(idrx, admin, strategist);
        merchantImpl = new MerchantAccount7702(address(idrx), address(taxVault), address(savingsVault));

        Vm.SignedDelegation memory auth = vm.signDelegation(address(merchantImpl), merchantPk);
        vm.attachDelegation(auth);
    }

    function test_StorageLocationMatchesERC7201FormulaAndZeroLowestByte() public view {
        bytes32 computed = keccak256(abi.encode(uint256(keccak256("meris.storage.MerchantAccount7702")) - 1))
            & ~bytes32(uint256(0xff));

        assertEq(computed, EXPECTED_STORAGE_LOCATION);
        assertEq(merchantImpl.ERC7201_STORAGE_SLOT(), computed);
        assertEq(uint8(uint256(computed)), 0x00);
    }

    function test_BaseSlotZeroUnchangedAfterCustomStateMutations() public {
        assertEq(vm.load(merchant, bytes32(0)), bytes32(0));
        assertEq(vm.load(address(merchantImpl), bytes32(0)), bytes32(0));

        address dummyRouter = makeAddr("dummyRouter");
        address dummyCreditLine = makeAddr("dummyCreditLine");
        merchantImpl.setProtocolSwapRouter(dummyRouter);
        merchantImpl.setProtocolCreditLine(dummyCreditLine);
        vm.mockCall(
            dummyCreditLine, abi.encodeWithSelector(IMerchantCreditLine.activeDebtIDR.selector, merchant), abi.encode(0)
        );

        uint256 opexCap = 25_000e18;
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signSweepConfig(opexCap, true, 0, deadline);

        MerchantAccount7702 delegatedMerchant = MerchantAccount7702(payable(merchant));
        delegatedMerchant.configureSweepWithSig(opexCap, true, deadline, sig);

        vm.prank(merchant);
        delegatedMerchant.setAuthorizedRelayer(relayer, uint64(block.timestamp + 7 days));

        uint256 paymentAmount = 100_000e18;
        idrx.mint(payer, paymentAmount);
        vm.startPrank(payer);
        idrx.approve(merchant, paymentAmount);
        delegatedMerchant.settleIncomingIDRX(paymentAmount, keccak256("ERC7201-BASE-SLOT-CHECK"));
        vm.stopPrank();

        assertEq(vm.load(merchant, bytes32(0)), bytes32(0));
        assertEq(vm.load(address(merchantImpl), bytes32(0)), bytes32(0));
        assertTrue(vm.load(merchant, EXPECTED_STORAGE_LOCATION) != bytes32(0));
    }

    function test_PrimaryStateGettersAccurateAfterMutations() public {
        address dummyRouter = makeAddr("dummyRouter");
        address dummyCreditLine = makeAddr("dummyCreditLine");
        merchantImpl.setProtocolSwapRouter(dummyRouter);
        merchantImpl.setProtocolCreditLine(dummyCreditLine);
        vm.mockCall(
            dummyCreditLine, abi.encodeWithSelector(IMerchantCreditLine.activeDebtIDR.selector, merchant), abi.encode(0)
        );

        MerchantAccount7702 delegatedMerchant = MerchantAccount7702(payable(merchant));

        uint256 opexCap = 30_000e18;
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signSweepConfig(opexCap, true, 0, deadline);
        delegatedMerchant.configureSweepWithSig(opexCap, true, deadline, sig);

        uint64 relayerExpiry = uint64(block.timestamp + 14 days);
        vm.prank(merchant);
        delegatedMerchant.setAuthorizedRelayer(relayer, relayerExpiry);

        uint256 paymentAmount = 100_000e18;
        idrx.mint(payer, paymentAmount);
        vm.startPrank(payer);
        idrx.approve(merchant, paymentAmount);
        MerchantAccount7702.SplitOutcome memory out =
            delegatedMerchant.settleIncomingIDRX(paymentAmount, keccak256("ERC7201-GETTER-CHECK"));
        vm.stopPrank();

        assertEq(merchantImpl.activeSwapRouter(), dummyRouter);
        assertEq(delegatedMerchant.activeSwapRouter(), dummyRouter);
        assertEq(merchantImpl.activeCreditLine(), dummyCreditLine);
        assertEq(delegatedMerchant.activeCreditLine(), dummyCreditLine);
        assertEq(delegatedMerchant.owner(), merchant);

        (address storedRelayer, uint64 storedExpiry, bool initialized) = delegatedMerchant.getRelayerConfig();
        assertEq(storedRelayer, relayer);
        assertEq(storedExpiry, relayerExpiry);
        assertTrue(initialized);

        (uint256 storedCap, bool autoSweepEnabled, uint256 sweptToVault, uint256 loanRepaid) =
            delegatedMerchant.getSweepConfig();
        assertEq(storedCap, opexCap);
        assertTrue(autoSweepEnabled);
        assertEq(sweptToVault, out.sweptToVaultAmount);
        assertEq(loanRepaid, 0);

        (uint256 grossProcessed, uint256 taxEscrowed, uint256 savingsDeposited, uint256 sigNonce) =
            delegatedMerchant.getAccountingStats();
        assertEq(grossProcessed, paymentAmount);
        assertEq(taxEscrowed, out.taxAmount);
        assertEq(savingsDeposited, out.savingsAmount + out.sweptToVaultAmount);
        assertEq(sigNonce, 1);

        IMerchantCreditScoring.CreditProfile memory profile = delegatedMerchant.getCreditProfile(merchant);
        assertEq(profile.totalVolumeIDR, paymentAmount);
        assertEq(profile.settlementCount, 1);
        assertEq(profile.totalTaxPaidIDR, out.taxAmount);
    }

    function _signSweepConfig(uint256 opexCap, bool autoSweepEnabled, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        MerchantAccount7702 delegatedMerchant = MerchantAccount7702(payable(merchant));
        bytes32 structHash = keccak256(
            abi.encode(
                delegatedMerchant.SWEEP_CONFIGURATION_TYPEHASH(),
                merchant,
                opexCap,
                autoSweepEnabled,
                nonce,
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", delegatedMerchant.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(merchantPk, digest);
        return abi.encodePacked(r, s, v);
    }
}
