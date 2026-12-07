// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {MockIDRX} from "../src/MockIDRX.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {MerchantAccount7702} from "../src/MerchantAccount7702.sol";
import {MerchantCreditLine} from "../src/MerchantCreditLine.sol";
import {KoraSwapRouter} from "../src/KoraSwapRouter.sol";

/**
 * @title DeployStage7
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Skrip deployment Stage 7 di Base Sepolia (Chain ID: 84532):
 *         1. Mendeploy `MockUSDC` (ERC-20 6 desimal + EIP-2612 Permit + Faucet turis).
 *         2. Mendeploy singleton `MerchantAccount7702` Stage 7 (Multi-Merchant Self-Service + Swap Router hook)
 *            serta menautkan `MerchantCreditLine` (memakai kontrak eksisting atau mendeploy pool baru).
 *         3. Mendeploy `KoraSwapRouter` (`1 USDC = 16.000 IDRX`) dan menautkannya ke `MerchantAccount7702`.
 *         4. Mencetak & menyuntikkan cadangan likuiditas `MockIDRX` (default Rp 160.000.000) ke `KoraSwapRouter`.
 */
contract DeployStage7 is Script {
    uint256 public constant BASE_SEPOLIA_CHAIN_ID = 84532;

    // Alamat kontrak inti Stage 1-4 yang telah live di Base Sepolia
    address public constant DEFAULT_MOCK_IDRX = 0xDB42d9b0e3F17e14D7a39945FE672FC7E1c6Bdad;
    address public constant DEFAULT_TAX_ESCROW_VAULT = 0x27789a2f6eC79Dd69E3c8d53C2466E14bffdCC93;
    address public constant DEFAULT_SAVINGS_VAULT = 0xB6c43d664560206011eaAdDf49D351fd49e6a0dA;

    uint256 public constant DEFAULT_EXCHANGE_RATE = 16_000e18; // 1 USDC = Rp 16.000 IDRX
    uint256 public constant DEFAULT_ROUTER_IDRX_RESERVE = 160_000_000e18; // Rp 160.000.000 (setara 10.000 USDC)
    uint256 public constant DEFAULT_CREDIT_POOL_LIQUIDITY = 25_000_000e18; // Rp 25.000.000

    struct Stage7Deployment {
        MockUSDC mockUsdc;
        MerchantAccount7702 merchantAccountImpl;
        MerchantCreditLine creditLine;
        KoraSwapRouter swapRouter;
    }

    function run() external returns (Stage7Deployment memory deployed) {
        uint256 deployerPrivateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);

        address admin = vm.envOr("PROTOCOL_ADMIN", deployer);
        if (admin == address(0)) admin = deployer;

        address relayer = vm.envOr("RELAYER_ADDRESS", deployer);
        if (relayer == address(0)) relayer = deployer;

        address idrxAddr = vm.envOr("MOCK_IDRX_ADDRESS", DEFAULT_MOCK_IDRX);
        address taxVaultAddr = vm.envOr("TAX_ESCROW_VAULT_ADDRESS", DEFAULT_TAX_ESCROW_VAULT);
        address savingsVaultAddr = vm.envOr("IDRX_SAVINGS_VAULT_ADDRESS", DEFAULT_SAVINGS_VAULT);
        address existingCreditLineAddr = vm.envOr("MERCHANT_CREDIT_LINE_ADDRESS", address(0));

        uint256 initialRate = vm.envOr("INITIAL_EXCHANGE_RATE_IDRX_WEI", DEFAULT_EXCHANGE_RATE);
        uint256 routerReserveIdrx = vm.envOr("INITIAL_ROUTER_IDRX_RESERVE_WEI", DEFAULT_ROUTER_IDRX_RESERVE);
        uint256 creditPoolIdrx = vm.envOr("INITIAL_CREDIT_POOL_IDR_WEI", DEFAULT_CREDIT_POOL_LIQUIDITY);

        console2.log("=========================================================");
        console2.log("  Meris Protocol Stage 7 - Multi-Merchant & USDC Router  ");
        console2.log("=========================================================");
        console2.log("Chain ID               :", block.chainid);
        console2.log("Deployer               :", deployer);
        console2.log("Relayer / Sponsor      :", relayer);
        console2.log("Existing MockIDRX      :", idrxAddr);
        console2.log("Existing TaxVault      :", taxVaultAddr);
        console2.log("Existing SavingsVault  :", savingsVaultAddr);

        vm.startBroadcast(deployerPrivateKey);

        // 1. Deploy MockUSDC (6 decimals + EIP-2612 Permit + Tourist Faucet)
        deployed.mockUsdc = new MockUSDC();

        // 2. Deploy Stage 7 MerchantAccount7702 singleton
        deployed.merchantAccountImpl = new MerchantAccount7702(idrxAddr, taxVaultAddr, savingsVaultAddr);

        // 3. Deploy atau sambungkan MerchantCreditLine ke singleton baru
        MockIDRX idrx = MockIDRX(idrxAddr);
        if (existingCreditLineAddr != address(0)) {
            deployed.creditLine = MerchantCreditLine(existingCreditLineAddr);
            deployed.merchantAccountImpl.setProtocolCreditLine(existingCreditLineAddr);
        } else {
            deployed.creditLine =
                new MerchantCreditLine(idrxAddr, address(deployed.merchantAccountImpl), admin, relayer);
            deployed.merchantAccountImpl.setProtocolCreditLine(address(deployed.creditLine));

            idrx.mint(deployer, creditPoolIdrx);
            idrx.approve(address(deployed.creditLine), creditPoolIdrx);
            deployed.creditLine.supplyLiquidity(creditPoolIdrx);
        }

        // 4. Deploy KoraSwapRouter (1 USDC = 16.000 IDRX) & tautkan ke MerchantAccount7702
        deployed.swapRouter = new KoraSwapRouter(
            address(deployed.mockUsdc),
            idrxAddr,
            address(deployed.merchantAccountImpl),
            admin,
            initialRate
        );
        deployed.merchantAccountImpl.setProtocolSwapRouter(address(deployed.swapRouter));

        // 5. Suntikkan cadangan likuiditas MockIDRX ke KoraSwapRouter
        idrx.mint(deployer, routerReserveIdrx);
        idrx.approve(address(deployed.swapRouter), routerReserveIdrx);
        deployed.swapRouter.supplyIdrxLiquidity(routerReserveIdrx);

        vm.stopBroadcast();

        require(
            deployed.merchantAccountImpl.activeSwapRouter() == address(deployed.swapRouter),
            "Stage7 check: SwapRouter wiring mismatch"
        );
        require(
            deployed.swapRouter.availableIdrxReserve() >= routerReserveIdrx,
            "Stage7 check: Router IDRX reserve seed failed"
        );

        console2.log("---------------------------------------------------------");
        console2.log("MockUSDC                :", address(deployed.mockUsdc));
        console2.log("MerchantAccount7702     :", address(deployed.merchantAccountImpl));
        console2.log("MerchantCreditLine      :", address(deployed.creditLine));
        console2.log("KoraSwapRouter          :", address(deployed.swapRouter));
        console2.log("Exchange Rate (wei/USDC):", deployed.swapRouter.exchangeRateIdrxPerUsdc());
        console2.log("Router Reserve (IDRX)   :", routerReserveIdrx);
        console2.log("=========================================================");
    }
}


