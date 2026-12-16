// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {MockIDRX} from "../src/MockIDRX.sol";
import {TaxEscrowVault} from "../src/TaxEscrowVault.sol";
import {IDRXSavingsVault} from "../src/IDRXSavingsVault.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";

/// @notice Deploys the core `MockIDRX`, `TaxEscrowVault`, `IDRXSavingsVault`, and `MerchantAccount7702` contracts on Base Sepolia.
contract DeployBaseSepolia is Script {
    uint256 public constant BASE_SEPOLIA_CHAIN_ID = 84532;

    struct DeploymentResult {
        MockIDRX idrx;
        TaxEscrowVault taxVault;
        IDRXSavingsVault savingsVault;
        MerchantAccount7702 merchantAccountImpl;
    }

    function run() external returns (DeploymentResult memory deployed) {
        uint256 deployerPrivateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);

        address admin = vm.envOr("PROTOCOL_ADMIN", deployer);
        if (admin == address(0)) admin = deployer;

        address strategist = vm.envOr("YIELD_STRATEGIST", deployer);
        if (strategist == address(0)) strategist = deployer;

        console2.log("=========================================================");
        console2.log("  Kora-PayFi Deployment - Programmable QRIS & Auto-Tax   ");
        console2.log("=========================================================");
        console2.log("Chain ID          :", block.chainid);
        if (block.chainid != BASE_SEPOLIA_CHAIN_ID) {
            console2.log("[WARN] Non-Base Sepolia Chain ID detected (expected 84532)");
        }
        console2.log("Deployer          :", deployer);
        console2.log("Protocol Admin    :", admin);
        console2.log("Yield Strategist  :", strategist);

        vm.startBroadcast(deployerPrivateKey);

        deployed.idrx = new MockIDRX();
        deployed.taxVault = new TaxEscrowVault(address(deployed.idrx));
        deployed.savingsVault = new IDRXSavingsVault(deployed.idrx, admin, strategist);
        deployed.merchantAccountImpl = new MerchantAccount7702(
            address(deployed.idrx), address(deployed.taxVault), address(deployed.savingsVault)
        );

        vm.stopBroadcast();

        require(deployed.idrx.decimals() == 18, "Deploy check: IDRX decimals != 18");
        require(address(deployed.taxVault.IDRX()) == address(deployed.idrx), "Deploy check: TaxVault asset mismatch");
        require(deployed.savingsVault.asset() == address(deployed.idrx), "Deploy check: SavingsVault asset mismatch");
        require(
            deployed.merchantAccountImpl.IMPLEMENTATION() == address(deployed.merchantAccountImpl),
            "Deploy check: Implementation self-anchor mismatch"
        );

        console2.log("---------------------------------------------------------");
        console2.log("MockIDRX               :", address(deployed.idrx));
        console2.log("TaxEscrowVault         :", address(deployed.taxVault));
        console2.log("IDRXSavingsVault (4626):", address(deployed.savingsVault));
        console2.log("MerchantAccount7702    :", address(deployed.merchantAccountImpl));
        console2.log("ERC-7201 Storage Slot  :");
        console2.logBytes32(deployed.merchantAccountImpl.ERC7201_STORAGE_SLOT());
        console2.log("=========================================================");
    }
}
