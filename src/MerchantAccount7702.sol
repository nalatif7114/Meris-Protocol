// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {TaxEscrowVault} from "./TaxEscrowVault.sol";

/**
 * @title MerchantAccount7702
 * @author Kora-PayFi Engineering
 * @notice Kontrak implementasi EIP-7702 untuk EOA Merchant UMKM pasca-hardfork Pectra/Prague.
 * @dev Arsitektur Keamanan Audit-Grade untuk Delegasi EOA EIP-7702:
 *      1. Zero Root-Slot Storage (ERC-7201 Namespaced Storage):
 *         EOA yang mendelegasikan kode ke berbagai smart account berisiko mengalami tabrakan slot (`slot 0..N`).
 *         Seluruh state persisten kontrak ini diisolasi ketat pada slot ERC-7201:
 *         `keccak256(abi.encode(uint256(keccak256("kora.payfi.storage.MerchantAccount7702")) - 1)) & ~bytes32(uint256(0xff))`
 *         = `0xed0812872645e01d391aa6fbcdfef7861fc3becde81892489a6722f356ce9700`.
 *         Selain itu, proteksi reentrancy memakai `ReentrancyGuardTransient` (EIP-1153 `TSTORE`/`TLOAD`)
 *         dan domain EIP-712 dihitung secara dinamis sehingga 0 slot root EOA tersentuh.
 *      2. Strict Session Key Privilege Separation (`authorizedRelayer`):
 *         Role `authorizedRelayer` HANYA dapat mengeksekusi `executeAutoSplit` (yang hanya berinteraksi
 *         dengan kontrak protokol immutable) dan TIDAK PERNAH dapat memanggil `withdrawOperational`,
 *         `withdrawNativeETH`, `transferOwnership`, atau memodifikasi konfigurasi relayer.
 *      3. Front-Running-Proof Initialization:
 *         Inisialisasi hanya sah jika dipanggil langsung oleh EOA itu sendiri (`msg.sender == address(this)`)
 *         atau disertai tanda tangan EIP-712 yang diverifikasi terhadap pemilik EOA (`initializeAndAutoSplitWithSig`).
 *      4. Native ETH & Token Receiver Compatibility:
 *         Mengimplementasikan `receive() external payable` dan hook penerima ERC-721/ERC-1155 agar EOA
 *         merchant tetap dapat menerima transfer ETH Base maupun NFT/SBT KYB setelah delegasi EIP-7702 aktif.
 */
contract MerchantAccount7702 is ReentrancyGuardTransient {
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

    /// @notice Batas minimum nominal split (200 wei = 2e-16 IDRX) agar potongan pajak 0,5% selalu >= 1 wei.
    uint256 public constant MIN_SPLIT_AMOUNT = 200;

    /**
     * @notice Lokasi slot ERC-7201 untuk namespace `"kora.payfi.storage.MerchantAccount7702"`.
     * @dev Diverifikasi terhadap formula standar:
     *      `keccak256(abi.encode(uint256(keccak256("kora.payfi.storage.MerchantAccount7702")) - 1)) & ~bytes32(uint256(0xff))`
     */
    bytes32 public constant ERC7201_STORAGE_SLOT =
        0xed0812872645e01d391aa6fbcdfef7861fc3becde81892489a6722f356ce9700;

    // --- EIP-712 Constants (Stateless / Zero Storage Slots) ---
    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("KoraMerchantAccount7702");
    bytes32 private constant VERSION_HASH = keccak256("1");
    bytes32 public constant SESSION_AUTHORIZATION_TYPEHASH = keccak256(
        "SessionKeyAuthorization(address merchantEOA,address relayer,uint64 expiry,uint256 nonce,uint256 deadline)"
    );

    // =============================================================
    //                           IMMUTABLES
    // =============================================================

    /// @notice Alamat kontrak singleton implementasi untuk mencegah pemanggilan langsung non-delegasi.
    address public immutable IMPLEMENTATION;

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
        // Slot +0 (dipadatkan 29 byte: 1 + 8 + 20 byte -> hemat 1 SLOAD)
        bool initialized;
        uint64 relayerExpiry; // 0 = berlaku hingga dicabut, > 0 = batas waktu unix detik
        address owner;
        // Slot +1
        address authorizedRelayer;
        // Slot +2..+5
        uint256 sigNonce;
        uint256 totalGrossProcessed;
        uint256 totalTaxEscrowed;
        uint256 totalSavingsDeposited;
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

    event OperationalFundsWithdrawn(address indexed merchantEOA, address indexed recipient, uint256 amount);

    event NativeETHWithdrawn(address indexed merchantEOA, address indexed recipient, uint256 amount);

    // =============================================================
    //                            ERRORS
    // =============================================================

    error ZeroAddress();
    error ZeroAmount();
    error DirectImplementationCallForbidden();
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

    /**
     * @dev Memastikan fungsi dieksekusi dalam konteks delegasi kode EIP-7702 milik EOA merchant,
     *      bukan dipanggil langsung ke alamat kontrak singleton `IMPLEMENTATION`.
     */
    modifier onlyDelegated() {
        if (address(this) == IMPLEMENTATION) revert DirectImplementationCallForbidden();
        _;
    }

    /**
     * @dev Membatasi akses eksklusif hanya kepada pemilik EOA merchant (`owner`).
     *      `authorizedRelayer` ditolak secara mutlak pada seluruh fungsi ber-modifier ini.
     */
    modifier onlyOwner() {
        MerchantStorage storage $ = _getMerchantStorage();
        if (msg.sender != _resolveOwner($)) revert UnauthorizedNotOwner(msg.sender);
        _;
    }

    /**
     * @dev Hanya mengizinkan `authorizedRelayer` (dengan sesi aktif) atau `owner` merchant.
     */
    modifier onlyRelayerOrOwner() {
        MerchantStorage storage $ = _getMerchantStorage();
        address currentOwner = _resolveOwner($);
        if (msg.sender != currentOwner) {
            address relayer = $.authorizedRelayer;
            if (relayer == address(0) || msg.sender != relayer) {
                revert UnauthorizedSplitExecutor(msg.sender);
            }
            uint64 expiry = $.relayerExpiry;
            if (expiry != 0 && block.timestamp > expiry) {
                revert RelayerSessionExpired(expiry, block.timestamp);
            }
        }
        _;
    }

    // =============================================================
    //                          CONSTRUCTOR
    // =============================================================

    /**
     * @param idrx_ Alamat kontrak `MockIDRX`.
     * @param taxVault_ Alamat kontrak `TaxEscrowVault`.
     * @param savingsVault_ Alamat kontrak `IDRXSavingsVault` (ERC-4626).
     */
    constructor(address idrx_, address taxVault_, address savingsVault_) {
        if (idrx_ == address(0) || taxVault_ == address(0) || savingsVault_ == address(0)) {
            revert ZeroAddress();
        }

        IMPLEMENTATION = address(this);
        IDRX = IERC20(idrx_);
        TAX_VAULT = TaxEscrowVault(taxVault_);
        SAVINGS_VAULT = IERC4626(savingsVault_);

        // Validasi integritas aset lintas kontrak saat deployment
        if (SAVINGS_VAULT.asset() != idrx_ || address(TAX_VAULT.IDRX()) != idrx_) {
            revert AssetVaultMismatch();
        }
    }

    /// @notice Memastikan EOA merchant tetap dapat menerima transfer ETH Base secara normal.
    receive() external payable {}

    // =============================================================
    //                 INITIALIZATION & SESSION KEYS
    // =============================================================

    /**
     * @notice Inisialisasi langsung oleh EOA merchant (`msg.sender == address(this)`) pasca delegasi EIP-7702.
     * @param relayer_ Alamat Session Key `authorizedRelayer` (boleh `address(0)` jika belum menunjuk relayer).
     * @param expiry_ Timestamp kedaluwarsa sesi relayer (`0` jika berlaku tanpa batas waktu hingga dicabut).
     */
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
     * @notice Onboarding gasless 1-transaksi oleh Relayer + eksekusi langsung `executeAutoSplit`.
     * @dev Cocok untuk UMKM yang memiliki `0 ETH` saat pertama kali menerima settlement QRIS `MockIDRX`.
     *      Relayer melampirkan `SignedDelegation` EIP-7702 dan tanda tangan EIP-712 merchant dalam satu transaksi.
     * @param amount Nominal `MockIDRX` yang akan langsung di-split.
     * @param relayer_ Alamat relayer pemegang Session Key (wajib sama dengan `msg.sender`).
     * @param expiry_ Batas waktu sesi relayer (`0` = tanpa kedaluwarsa).
     * @param deadline Batas waktu validitas tanda tangan EIP-712.
     * @param merchantSignature Tanda tangan ECDSA EIP-712 dari pemilik EOA merchant.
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
        if (relayer_ == address(0)) revert ZeroAddress();
        if (msg.sender != relayer_) revert UnauthorizedSplitExecutor(msg.sender);
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);
        if (expiry_ != 0 && block.timestamp > expiry_) revert RelayerSessionExpired(expiry_, block.timestamp);

        MerchantStorage storage $ = _getMerchantStorage();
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

        return _executeSplit(amount, $);
    }

    // =============================================================
    //                    CORE PAYFI AUTO-SPLIT
    // =============================================================

    /**
     * @notice Membagi saldo `MockIDRX` di dalam EOA merchant secara atomik ke 3 kantong alokasi:
     *         - `0,5%`  (50 bps)   -> `TaxEscrowVault` (terkunci 30 hari untuk PPh Final UMKM).
     *         - `79,5%` (7950 bps) -> `IDRXSavingsVault` (`sIDRX` shares dikirim langsung ke EOA merchant).
     *         - `20,0%` (2000 bps) -> tetap cair di saldo EOA merchant sebagai modal kerja operasional.
     * @dev Hanya dapat dipanggil oleh `authorizedRelayer` atau `owner` merchant.
     *      Selisih pembulatan integer (maksimal 2 wei) tetap tertinggal aman di saldo cair EOA merchant.
     * @param amount Nominal kotor `MockIDRX` di EOA merchant yang akan diproses.
     */
    function executeAutoSplit(uint256 amount)
        external
        onlyDelegated
        onlyRelayerOrOwner
        nonReentrant
        returns (uint256 taxAmount, uint256 savingsAmount, uint256 operationalAmount, uint256 sharesMinted)
    {
        MerchantStorage storage $ = _getMerchantStorage();
        return _executeSplit(amount, $);
    }

    // =============================================================
    //              OWNER-EXCLUSIVE TREASURY & GOVERNANCE
    // =============================================================

    /**
     * @notice Menarik dana operasional `MockIDRX` cair dari EOA merchant ke alamat tujuan (mis. supplier/off-ramp).
     * @dev DILARANG KERAS bagi `authorizedRelayer` (`onlyOwner`).
     */
    function withdrawOperational(address to, uint256 amount) external onlyDelegated onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        IDRX.safeTransfer(to, amount);
        emit OperationalFundsWithdrawn(address(this), to, amount);
    }

    /**
     * @notice Menarik saldo native ETH dari EOA merchant. Hanya dapat dipanggil oleh `owner`.
     */
    function withdrawNativeETH(address payable to, uint256 amount) external onlyDelegated onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        (bool success,) = to.call{value: amount}("");
        if (!success) revert ETHTransferFailed();
        emit NativeETHWithdrawn(address(this), to, amount);
    }

    /**
     * @notice Memperbarui alamat Session Key `authorizedRelayer` beserta masa berlakunya.
     * @dev Hanya dapat dipanggil oleh `owner`.
     */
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

    /**
     * @notice Mencabut hak akses Session Key `authorizedRelayer` secara instan.
     */
    function revokeRelayer() external onlyDelegated onlyOwner {
        MerchantStorage storage $ = _getMerchantStorage();
        address previous = $.authorizedRelayer;
        $.authorizedRelayer = address(0);
        $.relayerExpiry = 0;
        emit AuthorizedRelayerUpdated(address(this), previous, address(0), 0);
    }

    /**
     * @notice Mengalihkan hak kepemilikan administratif akun merchant ke alamat baru.
     * @dev DILARANG KERAS bagi `authorizedRelayer` (`onlyOwner`).
     */
    function transferOwnership(address newOwner) external onlyDelegated onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        MerchantStorage storage $ = _getMerchantStorage();
        address previousOwner = _resolveOwner($);
        $.initialized = true;
        $.owner = newOwner;
        emit OwnershipTransferred(address(this), previousOwner, newOwner);
    }

    // =============================================================
    //                         VIEW FUNCTIONS
    // =============================================================

    /// @notice Mengembalikan pemilik aktif akun merchant saat ini.
    function owner() external view returns (address) {
        return _resolveOwner(_getMerchantStorage());
    }

    /// @notice Mengembalikan alamat `authorizedRelayer` beserta waktu kedaluwarsanya.
    function getRelayerConfig() external view returns (address relayer, uint64 expiry, bool initialized) {
        MerchantStorage storage $ = _getMerchantStorage();
        return ($.authorizedRelayer, $.relayerExpiry, $.initialized);
    }

    /// @notice Mengembalikan statistik akuntansi kumulatif merchant yang tersimpan di ERC-7201 namespace.
    function getAccountingStats()
        external
        view
        returns (uint256 grossProcessed, uint256 taxEscrowed, uint256 savingsDeposited, uint256 nonce)
    {
        MerchantStorage storage $ = _getMerchantStorage();
        return ($.totalGrossProcessed, $.totalTaxEscrowed, $.totalSavingsDeposited, $.sigNonce);
    }

    /// @notice Menghitung EIP-712 Domain Separator dinamis yang terikat pada `block.chainid` dan alamat EOA `address(this)`.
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

    function _executeSplit(uint256 amount, MerchantStorage storage $)
        private
        returns (uint256 taxAmount, uint256 savingsAmount, uint256 operationalAmount, uint256 sharesMinted)
    {
        if (amount < MIN_SPLIT_AMOUNT) revert AmountTooSmall(amount, MIN_SPLIT_AMOUNT);

        uint256 balanceBefore = IDRX.balanceOf(address(this));
        if (balanceBefore < amount) revert InsufficientIDRXBalance(balanceBefore, amount);

        // Perhitungan presisi tinggi bebas intermediate-overflow dengan Math.mulDiv
        taxAmount = Math.mulDiv(amount, TAX_BPS, BPS_DENOMINATOR);
        savingsAmount = Math.mulDiv(amount, SAVINGS_BPS, BPS_DENOMINATOR);
        operationalAmount = amount - taxAmount - savingsAmount;

        // Effects sebelum Interactions (CEI Pattern)
        $.totalGrossProcessed += amount;
        $.totalTaxEscrowed += taxAmount;
        $.totalSavingsDeposited += savingsAmount;

        // 1. Setor 0,5% (50 bps) PPh Final UMKM ke TaxEscrowVault atas nama EOA merchant (`address(this)`)
        IDRX.forceApprove(address(TAX_VAULT), taxAmount);
        TAX_VAULT.accrueTax(address(this), taxAmount);

        // 2. Setor 79,5% (7950 bps) ke IDRXSavingsVault ERC-4626 dengan shares dikirim ke EOA merchant (`address(this)`)
        IDRX.forceApprove(address(SAVINGS_VAULT), savingsAmount);
        sharesMinted = SAVINGS_VAULT.deposit(savingsAmount, address(this));
        if (sharesMinted == 0) revert ZeroSavingsSharesMinted();

        // 3. Porsi 20,0% (2000 bps) + eventual rounding dust (<= 2 wei) otomatis tetap cair di saldo EOA merchant
        emit AutoSplitExecuted(
            address(this), msg.sender, amount, taxAmount, savingsAmount, operationalAmount, sharesMinted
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
