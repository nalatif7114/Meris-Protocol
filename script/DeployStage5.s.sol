// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {MockIDRX} from "../src/MockIDRX.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";
import {MerchantCreditLine} from "../src/MerchantCreditLine.sol";

/**
 * @title DeployStage5
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Skrip deployment inkremental Stage 5 di Base Sepolia (Chain ID: 84532):
 *         1. Menggunakan kontrak `MockIDRX`, `TaxEscrowVault`, dan `IDRXSavingsVault` yang sudah live.
 *         2. Mendeploy implementasi baru `MerchantAccount7702` (dengan dukungan Auto-Sweep & Credit Telemetry).
 *         3. Mendeploy `MerchantCreditLine` dan menautkannya ke `MerchantAccount7702`.
 *         4. Mencetak & menyuntikkan likuiditas awal `MockIDRX` (default Rp 25.000.000) ke pool kredit.
 */
contract DeployStage5 is Script {
    uint256 public constant BASE_SEPOLIA_CHAIN_ID = 84532;

    // Alamat kontrak Stage 1-4 yang telah live di Base Sepolia (fallback otomatis jika env tidak diset)
    address public constant DEFAULT_MOCK_IDRX = 0xDB42d9b0e3F17e14D7a39945FE672FC7E1c6Bdad;
    address public constant DEFAULT_TAX_ESCROW_VAULT = 0x27789A2f6eC79dd69E3c8D53C2466E14BFfdCC93;
    address public constant DEFAULT_SAVINGS_VAULT = 0xB6C43d664560206011Eaaddf49d351Fd49e6A0dA;

    uint256 public constant DEFAULT_INITIAL_CREDIT_LIQUIDITY = 25_000_000e18; // Rp 25.000.000

    struct Stage5Deployment {
        MerchantAccount7702 merchantAccountImpl;
        MerchantCreditLine creditLine;
    }

    function run() external returns (Stage5Deployment memory deployed) {
        uint256 deployerPrivateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);

        address admin = vm.envOr("PROTOCOL_ADMIN", deployer);
        if (admin == address(0)) admin = deployer;

        address relayer = vm.envOr("RELAYER_ADDRESS", deployer);
        if (relayer == address(0)) relayer = deployer;

        address idrxAddr = vm.envOr("MOCK_IDRX_ADDRESS", DEFAULT_MOCK_IDRX);
        address taxVaultAddr = vm.envOr("TAX_ESCROW_VAULT_ADDRESS", DEFAULT_TAX_ESCROW_VAULT);
        address savingsVaultAddr = vm.envOr("IDRX_SAVINGS_VAULT_ADDRESS", DEFAULT_SAVINGS_VAULT);
        uint256 initialLiquidity = vm.envOr("INITIAL_CREDIT_POOL_IDR_WEI", DEFAULT_INITIAL_CREDIT_LIQUIDITY);

        console2.log("=========================================================");
        console2.log("  Meris Protocol Stage 5 Deployment - Credit & Sweep     ");
        console2.log("=========================================================");
        console2.log("Chain ID               :", block.chainid);
        console2.log("Deployer               :", deployer);
        console2.log("Relayer / Disburser    :", relayer);
        console2.log("Existing MockIDRX      :", idrxAddr);
        console2.log("Existing TaxVault      :", taxVaultAddr);
        console2.log("Existing SavingsVault  :", savingsVaultAddr);

        vm.startBroadcast(deployerPrivateKey);

        // 1. Deploy upgraded singleton MerchantAccount7702
        deployed.merchantAccountImpl = new MerchantAccount7702(idrxAddr, taxVaultAddr, savingsVaultAddr);

        // 2. Deploy MerchantCreditLine pool & wire to MerchantAccount7702
        deployed.creditLine = new MerchantCreditLine(idrxAddr, address(deployed.merchantAccountImpl), admin, relayer);
        deployed.merchantAccountImpl.setProtocolCreditLine(address(deployed.creditLine));

        // 3. Seed initial MockIDRX working-capital liquidity into MerchantCreditLine
        MockIDRX idrx = MockIDRX(idrxAddr);
        idrx.mint(deployer, initialLiquidity);
        idrx.approve(address(deployed.creditLine), initialLiquidity);
        deployed.creditLine.supplyLiquidity(initialLiquidity);

        vm.stopBroadcast();

        require(
            deployed.merchantAccountImpl.activeCreditLine() == address(deployed.creditLine),
            "Stage5 check: CreditLine wiring mismatch"
        );
        require(
            idrx.balanceOf(address(deployed.creditLine)) >= initialLiquidity,
            "Stage5 check: Pool liquidity seed failed"
        );

        console2.log("---------------------------------------------------------");
        console2.log("New MerchantAccount7702 :", address(deployed.merchantAccountImpl));
        console2.log("MerchantCreditLine      :", address(deployed.creditLine));
        console2.log("Seeded Liquidity (wei)  :", initialLiquidity);
        console2.log("=========================================================");
    }
}
