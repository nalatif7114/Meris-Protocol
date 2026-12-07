// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {TaxEscrowVault} from "./TaxEscrowVault.sol";
import {IMerchantCreditLine, IMerchantCreditScoring} from "./interfaces/IMerchantCredit.sol";

/**
 * @title MerchantAccount7702
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Kontrak implementasi EIP-7702 untuk EOA Merchant UMKM pasca-Pectra dengan:
 *         - ERC-7201 Namespaced Storage (`0xed0812872645e01d391aa6fbcdfef7861fc3becde81892489a6722f356ce9700`)
 *         - Atomic 3-Way Settlement (`20%` OpEx, `79.5%` ERC-4626 Yield Vault, `0.5%` PPh Final Tax Escrow)
 *         - Stage 5 Dynamic OpEx Cap & Auto-Sweep ke `IDRXSavingsVault` (`sIDRX`)
 *         - Stage 5 On-Chain Cash-Flow Credit Telemetry (`getCreditProfile`: skor `0-1000` & `maxCreditLimitIDR`)
 *         - Stage 5 Auto-Repayment Hook (`15%` / `1500 bps` potong otomatis saat `activeDebtIDR > 0`)
 */
contract MerchantAccount7702 is ReentrancyGuardTransient, IMerchantCreditScoring {
    using SafeERC20 for IERC20;

    // =============================================================
    //                    CONSTANTS & BPS CONFIG
    // =============================================================

    /// @notice Penyebut basis poin (100,00% = 10.000 bps).
    uint256 public constant BPS_DENOMINATOR = 10_000;

    /// @notice Alokasi PPh Final UMKM: 0,50% = 50 bps -> `TaxEscrowVault`.
    uint256 public constant TAX_BPS = 50;

    /// @notice Alokasi laba/tabungan produktif: 79,50% = 7.950 bps -> `IDRXSavingsVault` (ERC-4626).
    uint256 public constant SAVINGS_BPS = 7_950;

    /// @notice Alokasi dana operasional cair: 20,00% = 2.000 bps -> tetap cair di saldo EOA merchant.
    uint256 public constant OPERATIONAL_BPS = 2_000;

    /// @notice Potongan cicilan otomatis kredit modal kerja saat `activeDebtIDR > 0`: 15,00% = 1.500 bps.
    uint256 public constant AUTO_REPAY_BPS = 1_500;

    /// @notice Rasio plafon kredit dasar terhadap total volume QRIS terverifikasi: 30,00% = 3.000 bps.
    uint256 public constant MAX_CREDIT_VOLUME_BPS = 3_000;

    /// @notice Skor kredit minimum agar memenuhi syarat penarikan modal kerja (`0 - 1000`).
    uint16 public constant MIN_ELIGIBLE_CREDIT_SCORE = 400;

    /// @notice Batas minimum nominal split (200 wei = 2e-16 IDRX) agar potongan pajak 0,5% >= 1 wei.
    uint256 public constant MIN_SPLIT_AMOUNT = 200;

    /**
     * @notice Lokasi slot ERC-7201 untuk namespace `"kora.payfi.storage.MerchantAccount7702"`.
     */
    bytes32 public constant ERC7201_STORAGE_SLOT =
        0xed0812872645e01d391aa6fbcdfef7861fc3becde81892489a6722f356ce9700;

    // --- EIP-712 Constants (Stateless / Zero Root Storage Slots) ---
    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("KoraMerchantAccount7702");
    bytes32 private constant VERSION_HASH = keccak256("1");
    bytes32 public constant SESSION_AUTHORIZATION_TYPEHASH = keccak256(
        "SessionKeyAuthorization(address merchantEOA,address relayer,uint64 expiry,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant SWEEP_CONFIGURATION_TYPEHASH = keccak256(
        "SweepConfiguration(address merchantEOA,uint256 opexCapIDR,bool autoSweepEnabled,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant MERCHANT_ONBOARDING_TYPEHASH = keccak256(
        "MerchantOnboarding(address merchantEOA,address owner,address relayer,uint64 expiry,uint256 nonce,uint256 deadline)"
    );

    // =============================================================
    //                           IMMUTABLES
    // =============================================================

    /// @notice Alamat kontrak singleton implementasi untuk mencegah pemanggilan langsung non-delegasi.
    address public immutable IMPLEMENTATION;

    /// @notice Alamat deployer protokol yang berhak menghubungkan modul `MerchantCreditLine` pada singleton.
    address public immutable PROTOCOL_DEPLOYER;

    /// @notice Kontrak token pembayaran `MockIDRX`.
    IERC20 public immutable IDRX;

    /// @notice Kontrak brankas pajak PPh Final UMKM 0,5%.
    TaxEscrowVault public immutable TAX_VAULT;

    /// @notice Kontrak brankas tabungan produktif ERC-4626 79,5%.
    IERC4626 public immutable SAVINGS_VAULT;

    // =============================================================
    //                ERC-7201 NAMESPACED STORAGE
    // =============================================================

    /// @custom:storage-location erc7201:kora.payfi.storage.MerchantAccount7702
    struct MerchantStorage {
        // Slot +0 (29 bytes: 1 + 8 + 20)
        bool initialized;
        uint64 relayerExpiry;
        address owner;
        // Slot +1 (21 bytes: 20 + 1)
        address authorizedRelayer;
        bool autoSweepEnabled;
        // Slot +2..+5 (Core accounting & replay protection)
        uint256 sigNonce;
        uint256 totalGrossProcessed; // == totalVolumeIDR
        uint256 totalTaxEscrowed; // == totalTaxPaidIDR
        uint256 totalSavingsDeposited;
        // Slot +6..+10 (Stage 5 Sweep & Credit Telemetry)
        uint256 opexCapIDR;
        uint256 settlementCount;
        uint256 totalSweptToVaultIDR;
        uint256 totalLoanRepaidIDR;
        address protocolCreditLine; // Hanya diisi pada storage singleton IMPLEMENTATION
        // Slot +11 (Stage 7 Cross-Currency Swap Router wiring pada singleton IMPLEMENTATION)
        address protocolSwapRouter;
    }

    struct SplitOutcome {
        uint256 repaidAmount;
        uint256 taxAmount;
        uint256 savingsAmount;
        uint256 sweptToVaultAmount;
        uint256 operationalAmount;
        uint256 sharesMinted;
    }

    // =============================================================
    //                            EVENTS
    // =============================================================

    event MerchantAccountInitialized(
        address indexed merchantEOA,
        address indexed owner,
        address indexed authorizedRelayer,
        uint64 relayerExpiry
    );

    event AuthorizedRelayerUpdated(
        address indexed merchantEOA,
        address indexed previousRelayer,
        address indexed newRelayer,
        uint64 expiry
    );

    event OwnershipTransferred(address indexed merchantEOA, address indexed previousOwner, address indexed newOwner);

    event AutoSplitExecuted(
        address indexed merchantEOA,
        address indexed executor,
        uint256 grossAmount,
        uint256 taxAmount,
        uint256 savingsAmount,
        uint256 operationalRetained,
        uint256 vaultSharesMinted
    );

    event SplitSettlementExecuted(
        address indexed merchantEOA,
        address indexed executor,
        uint256 grossAmount,
        uint256 repaidAmount,
        uint256 taxAmount,
        uint256 baseSavingsAmount,
        uint256 sweptToVaultAmount,
        uint256 operationalRetained,
        uint256 vaultSharesMinted
    );

    event SweepRulesConfigured(address indexed merchantEOA, uint256 opexCapIDR, bool autoSweepEnabled);

    event ProtocolCreditLineConfigured(address indexed creditLine);

    event ProtocolSwapRouterConfigured(address indexed swapRouter);

    event IncomingQRISSettled(
        address indexed merchantEOA,
        address indexed payer,
        uint256 amount,
        bytes32 indexed qrisReferenceId
    );

    event OperationalFundsWithdrawn(address indexed merchantEOA, address indexed recipient, uint256 amount);

    event NativeETHWithdrawn(address indexed merchantEOA, address indexed recipient, uint256 amount);

    // =============================================================
    //                            ERRORS
    // =============================================================

    error ZeroAddress();
    error ZeroAmount();
    error DirectImplementationCallForbidden();
    error MustCallOnImplementationSingleton();
    error UnauthorizedProtocolDeployer(address caller);
    error AlreadyInitialized();
    error OnlySelfEOACanInitialize(address caller);
    error UnauthorizedNotOwner(address caller);
    error UnauthorizedSplitExecutor(address caller);
    error RelayerSessionExpired(uint64 expiry, uint256 currentTimestamp);
    error SignatureExpired(uint256 deadline, uint256 currentTimestamp);
    error InvalidMerchantSignature(address recoveredSigner);
    error AmountTooSmall(uint256 amount, uint256 minimumRequired);
    error InsufficientIDRXBalance(uint256 available, uint256 required);
    error ZeroSavingsSharesMinted();
    error AssetVaultMismatch();
    error ETHTransferFailed();

    // =============================================================
    //                           MODIFIERS
    // =============================================================

    modifier onlyDelegated() {
        if (address(this) == IMPLEMENTATION) revert DirectImplementationCallForbidden();
        _;
    }

    modifier onlyOwner() {
        MerchantStorage storage $ = _getMerchantStorage();
        if (msg.sender != _resolveOwner($)) revert UnauthorizedNotOwner(msg.sender);
        _;
    }

    modifier onlyRelayerOrOwner() {
        MerchantStorage storage $ = _getMerchantStorage();
        address currentOwner = _resolveOwner($);
        if (msg.sender != currentOwner) {
            address swapRouter = activeSwapRouter();
            if (swapRouter == address(0) || msg.sender != swapRouter) {
                address relayer = $.authorizedRelayer;
                if (relayer == address(0) || msg.sender != relayer) {
                    revert UnauthorizedSplitExecutor(msg.sender);
                }
                uint64 expiry = $.relayerExpiry;
                if (expiry != 0 && block.timestamp > expiry) {
                    revert RelayerSessionExpired(expiry, block.timestamp);
                }
            }
        }
        _;
    }

    // =============================================================
    //                          CONSTRUCTOR
    // =============================================================

    constructor(address idrx_, address taxVault_, address savingsVault_) {
        if (idrx_ == address(0) || taxVault_ == address(0) || savingsVault_ == address(0)) {
            revert ZeroAddress();
        }

        IMPLEMENTATION = address(this);
        PROTOCOL_DEPLOYER = msg.sender;
        IDRX = IERC20(idrx_);
        TAX_VAULT = TaxEscrowVault(taxVault_);
        SAVINGS_VAULT = IERC4626(savingsVault_);

        if (SAVINGS_VAULT.asset() != idrx_ || address(TAX_VAULT.IDRX()) != idrx_) {
            revert AssetVaultMismatch();
        }
    }

    receive() external payable {}

    // =============================================================
    //            SINGLETON PROTOCOL CREDIT LINE WIRING
    // =============================================================

    /**
     * @notice Menghubungkan kontrak `MerchantCreditLine` pada singleton `IMPLEMENTATION`.
     * @dev Hanya dapat dipanggil langsung pada alamat `IMPLEMENTATION` oleh `PROTOCOL_DEPLOYER`.
     */
    function setProtocolCreditLine(address creditLine_) external {
        if (address(this) != IMPLEMENTATION) revert MustCallOnImplementationSingleton();
        if (msg.sender != PROTOCOL_DEPLOYER) revert UnauthorizedProtocolDeployer(msg.sender);
        if (creditLine_ == address(0)) revert ZeroAddress();

        MerchantStorage storage $ = _getMerchantStorage();
        $.protocolCreditLine = creditLine_;
        emit ProtocolCreditLineConfigured(creditLine_);
    }

    /**
     * @notice Mengembalikan alamat `MerchantCreditLine` aktif yang terdaftar pada singleton protokol.
     */
    function activeCreditLine() public view returns (address) {
        if (address(this) == IMPLEMENTATION) {
            return _getMerchantStorage().protocolCreditLine;
        }
        return MerchantAccount7702(payable(IMPLEMENTATION)).activeCreditLine();
    }

    /**
     * @notice Menghubungkan kontrak `KoraSwapRouter` pada singleton `IMPLEMENTATION` (Stage 7).
     * @dev Hanya dapat dipanggil langsung pada alamat `IMPLEMENTATION` oleh `PROTOCOL_DEPLOYER`.
     */
    function setProtocolSwapRouter(address swapRouter_) external {
        if (address(this) != IMPLEMENTATION) revert MustCallOnImplementationSingleton();
        if (msg.sender != PROTOCOL_DEPLOYER) revert UnauthorizedProtocolDeployer(msg.sender);
        if (swapRouter_ == address(0)) revert ZeroAddress();

        MerchantStorage storage $ = _getMerchantStorage();
        $.protocolSwapRouter = swapRouter_;
        emit ProtocolSwapRouterConfigured(swapRouter_);
    }

    /**
     * @notice Mengembalikan alamat `KoraSwapRouter` aktif yang terdaftar pada singleton protokol.
     */
    function activeSwapRouter() public view returns (address) {
        if (address(this) == IMPLEMENTATION) {
            return _getMerchantStorage().protocolSwapRouter;
        }
        return MerchantAccount7702(payable(IMPLEMENTATION)).activeSwapRouter();
    }

    // =============================================================
    //                 INITIALIZATION & SESSION KEYS
    // =============================================================

    function initialize(address relayer_, uint64 expiry_) external onlyDelegated {
        if (msg.sender != address(this)) revert OnlySelfEOACanInitialize(msg.sender);

        MerchantStorage storage $ = _getMerchantStorage();
        if ($.initialized) revert AlreadyInitialized();

        $.initialized = true;
        $.owner = address(this);
        $.authorizedRelayer = relayer_;
        $.relayerExpiry = expiry_;

        emit MerchantAccountInitialized(address(this), address(this), relayer_, expiry_);
    }

    /**
     * @notice Stage 7 Self-Service Activation: Mengaktifkan storage EOA merchant secara mandiri
     *         di dalam transaksi delegasi EIP-7702 Type `0x04` tanpa memerlukan whitelist kontrak
     *         maupun ETH di saldo EOA merchant.
     * @dev Aman dipanggil secara permissionless karena hanya mematerialisasikan default `owner = address(this)`
     *      apabila akun belum diinisialisasi (idempotent bila sudah diinisialisasi).
     */
    function activateSelfService() external onlyDelegated {
        MerchantStorage storage $ = _getMerchantStorage();
        if (!$.initialized) {
            $.initialized = true;
            $.owner = address(this);
            emit MerchantAccountInitialized(address(this), address(this), address(0), 0);
        }
    }

    /**
     * @notice Stage 7 Gasless 1-Click Onboarding: Menginisialisasi kepemilikan EOA merchant dan session key
     *         Relayer dalam 1 transaksi `Type 0x04` menggunakan tanda tangan EIP-712 tanpa pembayaran awal.
     * @param owner_ Pemilik otoritatif brankas (gunakan `address(0)` atau `address(this)` untuk self-owned EOA).
     * @param relayer_ Alamat Relayer yang diizinkan memicu auto-split.
     * @param expiry_ Batas waktu sesi Relayer (`0` untuk sesi berkelanjutan hingga dicabut).
     * @param deadline Batas kedaluwarsa tanda tangan EIP-712.
     * @param merchantSignature Tanda tangan ECDSA dari pemilik EOA saat ini.
     */
    function initializeWithSig(
        address owner_,
        address relayer_,
        uint64 expiry_,
        uint256 deadline,
        bytes calldata merchantSignature
    ) external onlyDelegated nonReentrant {
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);
        if (expiry_ != 0 && block.timestamp > expiry_) revert RelayerSessionExpired(expiry_, block.timestamp);

        address resolvedTargetOwner = owner_ == address(0) ? address(this) : owner_;

        MerchantStorage storage $ = _getMerchantStorage();
        address currentOwner = _resolveOwner($);

        uint256 currentNonce = $.sigNonce;
        unchecked {
            $.sigNonce = currentNonce + 1;
        }

        bytes32 structHash = keccak256(
            abi.encode(
                MERCHANT_ONBOARDING_TYPEHASH,
                address(this),
                resolvedTargetOwner,
                relayer_,
                expiry_,
                currentNonce,
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
        address signer = ECDSA.recover(digest, merchantSignature);
        if (signer != currentOwner) revert InvalidMerchantSignature(signer);

        bool wasInitialized = $.initialized;
        address previousRelayer = $.authorizedRelayer;
        $.initialized = true;
        $.owner = resolvedTargetOwner;
        $.authorizedRelayer = relayer_;
        $.relayerExpiry = expiry_;

        if (!wasInitialized) {
            emit MerchantAccountInitialized(address(this), resolvedTargetOwner, relayer_, expiry_);
        } else {
            if (resolvedTargetOwner != currentOwner) {
                emit OwnershipTransferred(address(this), currentOwner, resolvedTargetOwner);
            }
            emit AuthorizedRelayerUpdated(address(this), previousRelayer, relayer_, expiry_);
        }
    }

    /**
     * @notice Onboarding gasless 1-transaksi oleh Relayer + eksekusi langsung split settlement.
     */
    function initializeAndAutoSplitWithSig(
        uint256 amount,
        address relayer_,
        uint64 expiry_,
        uint256 deadline,
        bytes calldata merchantSignature
    )
        external
        onlyDelegated
        nonReentrant
        returns (uint256 taxAmount, uint256 savingsAmount, uint256 operationalAmount, uint256 sharesMinted)
    {
        MerchantStorage storage $ = _validateAndApplySessionSig(relayer_, expiry_, deadline, merchantSignature);
        SplitOutcome memory out = _executeSplit(amount, $);
        return (out.taxAmount, out.savingsAmount + out.sweptToVaultAmount, out.operationalAmount, out.sharesMinted);
    }

    /**
     * @notice Varian Stage 5 dari onboarding gasless yang mengembalikan rincian `SplitOutcome` lengkap
     *         termasuk `repaidAmount` (cicilan kredit 15%) dan `sweptToVaultAmount` (auto-sweep OpEx cap).
     */
    function initializeAndSplitSettlementWithSig(
        uint256 amount,
        address relayer_,
        uint64 expiry_,
        uint256 deadline,
        bytes calldata merchantSignature
    ) external onlyDelegated nonReentrant returns (SplitOutcome memory outcome) {
        MerchantStorage storage $ = _validateAndApplySessionSig(relayer_, expiry_, deadline, merchantSignature);
        return _executeSplit(amount, $);
    }

    // =============================================================
    //         CORE PAYFI AUTO-SPLIT & STAGE 5 SETTLEMENT
    // =============================================================

    /**
     * @notice Fungsi kompatibel Stage 1-4 untuk membagi saldo `MockIDRX` di EOA merchant secara atomik.
     */
    function executeAutoSplit(uint256 amount)
        external
        onlyDelegated
        onlyRelayerOrOwner
        nonReentrant
        returns (uint256 taxAmount, uint256 savingsAmount, uint256 operationalAmount, uint256 sharesMinted)
    {
        MerchantStorage storage $ = _getMerchantStorage();
        SplitOutcome memory out = _executeSplit(amount, $);
        return (out.taxAmount, out.savingsAmount + out.sweptToVaultAmount, out.operationalAmount, out.sharesMinted);
    }

    /**
     * @notice Fungsi settlement Stage 5 yang memproses:
     *         1. Auto-Repayment 15% (`1500 bps`) ke `MerchantCreditLine` jika `activeDebtIDR > 0`.
     *         2. Split sisa dana: `0,5%` Pajak PPh -> `79,5%` Tabungan `sIDRX` -> `20,0%` Operasional Cair.
     *         3. Dynamic OpEx Cap Auto-Sweep: jika `autoSweepEnabled` aktif dan saldo operasional melampaui
     *            `opexCapIDR`, kelebihan porsi operasional otomatis disetor ke `IDRXSavingsVault` (`sIDRX`).
     */
    function executeSplitSettlement(uint256 amount)
        external
        onlyDelegated
        onlyRelayerOrOwner
        nonReentrant
        returns (SplitOutcome memory outcome)
    {
        MerchantStorage storage $ = _getMerchantStorage();
        return _executeSplit(amount, $);
    }

    /**
     * @notice Stage 7 Self-Service Incoming QRIS Settlement: Menarik `amount` `MockIDRX` baru dari pembayar/Relayer
     *         ke EOA merchant yang telah terdelegasi EIP-7702 dan langsung membagi dana baru tersebut secara atomik.
     * @dev Memungkinkan EOA mana pun yang baru menandatangani delegasi EIP-7702 Type `0x04` langsung menerima
     *      settlement QRIS tanpa whitelist maupun pre-registrasi session key, sementara saldo OpEx 20% yang
     *      sudah mengendap di EOA tetap terlindungi penuh.
     */
    function settleIncomingIDRX(uint256 amount, bytes32 qrisReferenceId)
        external
        onlyDelegated
        nonReentrant
        returns (SplitOutcome memory outcome)
    {
        if (amount < MIN_SPLIT_AMOUNT) revert AmountTooSmall(amount, MIN_SPLIT_AMOUNT);
        MerchantStorage storage $ = _getMerchantStorage();
        IDRX.safeTransferFrom(msg.sender, address(this), amount);
        emit IncomingQRISSettled(address(this), msg.sender, amount, qrisReferenceId);
        return _executeSplit(amount, $);
    }

    // =============================================================
    //          STAGE 5: PROGRAMMABLE OPEX CAP & AUTO-SWEEP
    // =============================================================

    /**
     * @notice Mengatur batas maksimum saldo operasional cair (`opexCapIDR`) dan status `autoSweepEnabled`.
     * @dev Hanya dapat dipanggil langsung oleh pemilik EOA merchant (`onlyOwner`).
     */
    function configureSweep(uint256 opexCapIDR_, bool autoSweepEnabled_) external onlyDelegated onlyOwner {
        MerchantStorage storage $ = _getMerchantStorage();
        if (!$.initialized) {
            $.initialized = true;
            $.owner = address(this);
        }
        $.opexCapIDR = opexCapIDR_;
        $.autoSweepEnabled = autoSweepEnabled_;
        emit SweepRulesConfigured(address(this), opexCapIDR_, autoSweepEnabled_);
    }

    /**
     * @notice Mengatur aturan `opexCapIDR` & `autoSweepEnabled` secara gasless menggunakan tanda tangan EIP-712 pemilik EOA.
     */
    function configureSweepWithSig(
        uint256 opexCapIDR_,
        bool autoSweepEnabled_,
        uint256 deadline,
        bytes calldata merchantSignature
    ) external onlyDelegated nonReentrant {
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);

        MerchantStorage storage $ = _getMerchantStorage();
        address currentOwner = _resolveOwner($);

        uint256 currentNonce = $.sigNonce;
        unchecked {
            $.sigNonce = currentNonce + 1;
        }

        bytes32 structHash = keccak256(
            abi.encode(SWEEP_CONFIGURATION_TYPEHASH, address(this), opexCapIDR_, autoSweepEnabled_, currentNonce, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
        address signer = ECDSA.recover(digest, merchantSignature);
        if (signer != currentOwner) revert InvalidMerchantSignature(signer);

        if (!$.initialized) {
            $.initialized = true;
            $.owner = currentOwner;
        }

        $.opexCapIDR = opexCapIDR_;
        $.autoSweepEnabled = autoSweepEnabled_;
        emit SweepRulesConfigured(address(this), opexCapIDR_, autoSweepEnabled_);
    }

    // =============================================================
    //              OWNER-EXCLUSIVE TREASURY & GOVERNANCE
    // =============================================================

    function withdrawOperational(address to, uint256 amount) external onlyDelegated onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        IDRX.safeTransfer(to, amount);
        emit OperationalFundsWithdrawn(address(this), to, amount);
    }

    function withdrawNativeETH(address payable to, uint256 amount) external onlyDelegated onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        (bool success,) = to.call{value: amount}("");
        if (!success) revert ETHTransferFailed();
        emit NativeETHWithdrawn(address(this), to, amount);
    }

    function setAuthorizedRelayer(address newRelayer, uint64 expiry) external onlyDelegated onlyOwner {
        MerchantStorage storage $ = _getMerchantStorage();
        if (!$.initialized) {
            $.initialized = true;
            $.owner = address(this);
        }
        address previous = $.authorizedRelayer;
        $.authorizedRelayer = newRelayer;
        $.relayerExpiry = expiry;
        emit AuthorizedRelayerUpdated(address(this), previous, newRelayer, expiry);
    }

    function revokeRelayer() external onlyDelegated onlyOwner {
        MerchantStorage storage $ = _getMerchantStorage();
        address previous = $.authorizedRelayer;
        $.authorizedRelayer = address(0);
        $.relayerExpiry = 0;
        emit AuthorizedRelayerUpdated(address(this), previous, address(0), 0);
    }

    function transferOwnership(address newOwner) external onlyDelegated onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        MerchantStorage storage $ = _getMerchantStorage();
        address previousOwner = _resolveOwner($);
        $.initialized = true;
        $.owner = newOwner;
        emit OwnershipTransferred(address(this), previousOwner, newOwner);
    }

    // =============================================================
    //           VIEW FUNCTIONS & ON-CHAIN CREDIT TELEMETRY
    // =============================================================

    function owner() external view returns (address) {
        return _resolveOwner(_getMerchantStorage());
    }

    function getRelayerConfig() external view returns (address relayer, uint64 expiry, bool initialized) {
        MerchantStorage storage $ = _getMerchantStorage();
        return ($.authorizedRelayer, $.relayerExpiry, $.initialized);
    }

    function getSweepConfig()
        external
        view
        returns (uint256 opexCapIDR, bool autoSweepEnabled, uint256 totalSweptToVaultIDR, uint256 totalLoanRepaidIDR)
    {
        MerchantStorage storage $ = _getMerchantStorage();
        return ($.opexCapIDR, $.autoSweepEnabled, $.totalSweptToVaultIDR, $.totalLoanRepaidIDR);
    }

    function getAccountingStats()
        external
        view
        returns (uint256 grossProcessed, uint256 taxEscrowed, uint256 savingsDeposited, uint256 nonce)
    {
        MerchantStorage storage $ = _getMerchantStorage();
        return ($.totalGrossProcessed, $.totalTaxEscrowed, $.totalSavingsDeposited, $.sigNonce);
    }

    /**
     * @notice Menghitung profil kredit on-chain (`0 - 1000`) dan plafon pinjaman (`maxCreditLimitIDR`)
     *         berdasarkan volume omzet QRIS terverifikasi, frekuensi transaksi, dan kepatuhan pajak PPh 0,5%.
     * @dev Aman dipanggil baik langsung pada `merchant` (EOA terdelegasi) maupun melalui singleton `IMPLEMENTATION`
     *      (mengembalikan profil nol tanpa revert apabila EOA merchant belum terdelegasi).
     */
    function getCreditProfile(address merchant) external view override returns (CreditProfile memory profile) {
        if (merchant == address(0)) return profile;

        if (merchant != address(this)) {
            bytes memory expectedCode = abi.encodePacked(hex"ef0100", IMPLEMENTATION);
            if (merchant.code.length != 23 || keccak256(merchant.code) != keccak256(expectedCode)) {
                return profile;
            }
            return MerchantAccount7702(payable(merchant)).getCreditProfile(merchant);
        }

        if (address(this) == IMPLEMENTATION) {
            return profile;
        }

        MerchantStorage storage $ = _getMerchantStorage();
        uint256 volume = $.totalGrossProcessed;
        uint256 count = $.settlementCount;
        uint256 taxPaid = $.totalTaxEscrowed;

        profile.totalVolumeIDR = volume;
        profile.settlementCount = count;
        profile.totalTaxPaidIDR = taxPaid;

        if (volume == 0 || count == 0) {
            return profile;
        }

        // Benchmark kepatuhan pajak: minimal 42 bps dari volume kotor (mengakomodasi potongan utang 15% sebelum pajak 50 bps)
        uint256 benchmarkTax = Math.mulDiv(volume, 42, BPS_DENOMINATOR);
        uint256 complianceBps = benchmarkTax == 0 || taxPaid >= benchmarkTax
            ? BPS_DENOMINATOR
            : Math.mulDiv(taxPaid, BPS_DENOMINATOR, benchmarkTax);
        if (complianceBps > BPS_DENOMINATOR) complianceBps = BPS_DENOMINATOR;
        profile.taxComplianceBps = complianceBps;

        // 1. Skor Volume QRIS Terverifikasi (0 - 450 poin; skala penuh pada Rp 1.000.000 untuk kelincahan UMKM/testnet)
        uint256 volumeBase = volume >= 50_000e18 ? 150 : Math.mulDiv(volume, 150, 50_000e18);
        uint256 volumeRamp = Math.mulDiv(volume, 300, 1_000_000e18);
        if (volumeRamp > 300) volumeRamp = 300;
        uint256 volumePoints = volumeBase + volumeRamp;

        // 2. Skor Konsistensi & Frekuensi Settlement (0 - 250 poin; 50 poin per transaksi hingga 5 transaksi)
        uint256 frequencyPoints = count * 50;
        if (frequencyPoints > 250) frequencyPoints = 250;

        // 3. Skor Kepatuhan Pajak PPh Final 0,5% (0 - 300 poin)
        uint256 taxPoints = Math.mulDiv(300, complianceBps, BPS_DENOMINATOR);

        uint256 rawScore = volumePoints + frequencyPoints + taxPoints;
        if (rawScore > 1000) rawScore = 1000;

        profile.creditScore = uint16(rawScore);
        profile.eligible = rawScore >= MIN_ELIGIBLE_CREDIT_SCORE;

        if (profile.eligible) {
            // Plafon maksimal = 30% dari totalVolumeIDR dikalikan rasio kepatuhan pajak (0 - 100%)
            uint256 baseLimit = Math.mulDiv(volume, MAX_CREDIT_VOLUME_BPS, BPS_DENOMINATOR);
            profile.maxCreditLimitIDR = Math.mulDiv(baseLimit, complianceBps, BPS_DENOMINATOR);
        }
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

    // =============================================================
    //           TOKEN RECEIVER HOOKS (EIP-7702 SAFE EOA)
    // =============================================================

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }

    // =============================================================
    //                       INTERNAL LOGIC
    // =============================================================

    function _validateAndApplySessionSig(
        address relayer_,
        uint64 expiry_,
        uint256 deadline,
        bytes calldata merchantSignature
    ) private returns (MerchantStorage storage $) {
        if (relayer_ == address(0)) revert ZeroAddress();
        if (msg.sender != relayer_) revert UnauthorizedSplitExecutor(msg.sender);
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);
        if (expiry_ != 0 && block.timestamp > expiry_) revert RelayerSessionExpired(expiry_, block.timestamp);

        $ = _getMerchantStorage();
        address currentOwner = _resolveOwner($);

        uint256 currentNonce = $.sigNonce;
        unchecked {
            $.sigNonce = currentNonce + 1;
        }

        bytes32 structHash = keccak256(
            abi.encode(SESSION_AUTHORIZATION_TYPEHASH, address(this), relayer_, expiry_, currentNonce, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
        address signer = ECDSA.recover(digest, merchantSignature);
        if (signer != currentOwner) revert InvalidMerchantSignature(signer);

        if (!$.initialized) {
            $.initialized = true;
            $.owner = currentOwner;
            emit MerchantAccountInitialized(address(this), currentOwner, relayer_, expiry_);
        } else {
            emit AuthorizedRelayerUpdated(address(this), $.authorizedRelayer, relayer_, expiry_);
        }

        $.authorizedRelayer = relayer_;
        $.relayerExpiry = expiry_;
    }

    function _executeSplit(uint256 amount, MerchantStorage storage $) private returns (SplitOutcome memory out) {
        if (amount < MIN_SPLIT_AMOUNT) revert AmountTooSmall(amount, MIN_SPLIT_AMOUNT);

        if (!$.initialized) {
            $.initialized = true;
            $.owner = address(this);
            emit MerchantAccountInitialized(address(this), address(this), $.authorizedRelayer, $.relayerExpiry);
        }

        uint256 balanceBefore = IDRX.balanceOf(address(this));
        if (balanceBefore < amount) revert InsufficientIDRXBalance(balanceBefore, amount);

        // Saldo operasional cair yang sudah mengendap di EOA sebelum transaksi settlement ini masuk
        uint256 preExistingOpEx = balanceBefore - amount;

        // 1. Auto-Repayment Hook (15% / 1500 bps) jika merchant memiliki utang aktif pada MerchantCreditLine
        address creditLineAddr = activeCreditLine();
        if (creditLineAddr != address(0)) {
            uint256 activeDebt = IMerchantCreditLine(creditLineAddr).activeDebtIDR(address(this));
            if (activeDebt > 0) {
                uint256 maxRepaySlice = Math.mulDiv(amount, AUTO_REPAY_BPS, BPS_DENOMINATOR);
                uint256 targetRepay = activeDebt < maxRepaySlice ? activeDebt : maxRepaySlice;
                if (targetRepay > 0) {
                    IDRX.forceApprove(creditLineAddr, targetRepay);
                    out.repaidAmount = IMerchantCreditLine(creditLineAddr).repayFromSettlement(address(this), targetRepay);
                    $.totalLoanRepaidIDR += out.repaidAmount;
                }
            }
        }

        uint256 distributable = amount - out.repaidAmount;

        // 2. Hitung rasio 3 kantong atas dana bersih pasca-potongan cicilan kredit
        out.taxAmount = Math.mulDiv(distributable, TAX_BPS, BPS_DENOMINATOR);
        out.savingsAmount = Math.mulDiv(distributable, SAVINGS_BPS, BPS_DENOMINATOR);
        out.operationalAmount = distributable - out.taxAmount - out.savingsAmount;

        // 3. Evaluasi Dynamic OpEx Cap & Auto-Sweep ke IDRXSavingsVault
        if ($.autoSweepEnabled && out.operationalAmount > 0) {
            uint256 cap = $.opexCapIDR;
            if (preExistingOpEx >= cap) {
                out.sweptToVaultAmount = out.operationalAmount;
            } else if (preExistingOpEx + out.operationalAmount > cap) {
                out.sweptToVaultAmount = (preExistingOpEx + out.operationalAmount) - cap;
            }
            out.operationalAmount -= out.sweptToVaultAmount;
        }

        uint256 totalVaultDeposit = out.savingsAmount + out.sweptToVaultAmount;

        // 4. Effects sebelum Interactions (CEI Pattern)
        $.totalGrossProcessed += amount;
        $.totalTaxEscrowed += out.taxAmount;
        $.totalSavingsDeposited += totalVaultDeposit;
        $.totalSweptToVaultIDR += out.sweptToVaultAmount;
        unchecked {
            $.settlementCount += 1;
        }

        // 5. Eksekusi transfer ke TaxEscrowVault & IDRXSavingsVault
        if (out.taxAmount > 0) {
            IDRX.forceApprove(address(TAX_VAULT), out.taxAmount);
            TAX_VAULT.accrueTax(address(this), out.taxAmount);
        }

        if (totalVaultDeposit > 0) {
            IDRX.forceApprove(address(SAVINGS_VAULT), totalVaultDeposit);
            out.sharesMinted = SAVINGS_VAULT.deposit(totalVaultDeposit, address(this));
            if (out.sharesMinted == 0) revert ZeroSavingsSharesMinted();
        }

        emit AutoSplitExecuted(
            address(this),
            msg.sender,
            amount,
            out.taxAmount,
            totalVaultDeposit,
            out.operationalAmount,
            out.sharesMinted
        );

        emit SplitSettlementExecuted(
            address(this),
            msg.sender,
            amount,
            out.repaidAmount,
            out.taxAmount,
            out.savingsAmount,
            out.sweptToVaultAmount,
            out.operationalAmount,
            out.sharesMinted
        );
    }

    function _resolveOwner(MerchantStorage storage $) private view returns (address) {
        return $.initialized ? $.owner : address(this);
    }

    function _getMerchantStorage() private pure returns (MerchantStorage storage $) {
        assembly {
            $.slot := ERC7201_STORAGE_SLOT
        }
    }
}
