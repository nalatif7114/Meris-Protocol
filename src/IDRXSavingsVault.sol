// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/**
 * @title IDRXSavingsVault
 * @author Kora-PayFi Engineering
 * @notice ERC-4626 Tokenized Yield Vault (`sIDRX`) untuk menampung 79,5% alokasi tabungan/laba UMKM.
 * @dev Fitur Keamanan Standar Audit:
 *      1. Virtual Shares Offset (`_decimalsOffset() = 3`): Memproteksi vault dari serangan inflasi share
 *         (first-depositor donation attack) tanpa menimbulkan pembulatan aset bagi deposan.
 *      2. Non-Custodial Pause Guarantee: Saat `pause()` diaktifkan dalam kondisi darurat, hanya `deposit`/`mint`
 *         yang dihentikan sementara `withdraw`/`redeem` tetap terbuka agar dana UMKM tidak pernah terjebak.
 *      3. Orphaned-Yield Guard & Opsional Anti-MEV Vesting: `distributeYield` menolak injeksi yield jika
 *         `totalSupply() == 0`, serta mendukung linear yield smoothing (`yieldVestingDuration`) untuk mencegah
 *         serangan sandwich MEV sesaat sebelum injeksi yield harian di produksi.
 */
contract IDRXSavingsVault is ERC4626, AccessControl, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // =============================================================
    //                           CONSTANTS
    // =============================================================

    /// @notice Role khusus strategist/treasury yang berwenang menyuntikkan yield harian ke vault.
    bytes32 public constant STRATEGIST_ROLE = keccak256("STRATEGIST_ROLE");

    /// @notice Batas maksimum durasi linear vesting yield (7 hari) agar yield tidak tertahan berlebihan.
    uint64 public constant MAX_VESTING_DURATION = 7 days;

    // =============================================================
    //                            STORAGE
    // =============================================================

    /// @notice Akumulasi historis yield IDRX yang telah didistribusikan ke dalam vault.
    uint256 public totalYieldDistributed;

    /// @notice Timestamp distribusi yield terakhir.
    uint256 public lastYieldDistributionTimestamp;

    /// @notice Durasi smoothing/vesting yield (default `0` = instan untuk simulasi; dapat diset misal `1 days` di mainnet).
    uint64 public yieldVestingDuration;

    /// @notice Timestamp berakhirnya periode linear vesting yield aktif.
    uint64 public vestingEndTimestamp;

    /// @notice Jangkar nominal yield yang sedang di-vest secara linear.
    uint256 public vestingAnchorAmount;

    // =============================================================
    //                            EVENTS
    // =============================================================

    /**
     * @notice Dipancarkan setiap kali strategist mendistribusikan yield harian ke vault.
     * @param strategist Alamat eksekutor pemilik `STRATEGIST_ROLE`.
     * @param yieldAmount Nominal IDRX yield yang disuntikkan.
     * @param effectiveTotalAssets Total aset aktif vault setelah distribusi.
     * @param timestamp Waktu blok distribusi yield.
     */
    event YieldDistributed(
        address indexed strategist,
        uint256 yieldAmount,
        uint256 effectiveTotalAssets,
        uint256 timestamp
    );

    /**
     * @notice Dipancarkan saat admin memperbarui parameter durasi linear vesting yield.
     */
    event YieldVestingDurationUpdated(uint64 previousDuration, uint64 newDuration);

    // =============================================================
    //                            ERRORS
    // =============================================================

    error ZeroAddress();
    error ZeroYieldAmount();
    error EmptyVaultCannotDistributeYield();
    error VestingDurationTooLong(uint64 requested, uint64 maxAllowed);

    // =============================================================
    //                          CONSTRUCTOR
    // =============================================================

    /**
     * @param asset_ Kontrak underlying token (`MockIDRX`).
     * @param admin_ Alamat pemilik `DEFAULT_ADMIN_ROLE`.
     * @param strategist_ Alamat pemilik `STRATEGIST_ROLE` untuk distribusi yield harian.
     */
    constructor(IERC20 asset_, address admin_, address strategist_)
        ERC20("Kora Savings IDRX", "sIDRX")
        ERC4626(asset_)
    {
        if (address(asset_) == address(0) || admin_ == address(0) || strategist_ == address(0)) {
            revert ZeroAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin_);
        _grantRole(STRATEGIST_ROLE, strategist_);
    }

    // =============================================================
    //                   YIELD & ADMIN OPERATIONS
    // =============================================================

    /**
     * @notice Menyimulasikan distribusi yield harian (mis. kupon SBN Ritel / pasar uang) ke seluruh pemegang `sIDRX`.
     * @dev Menaikkan rasio `totalAssets() / totalSupply()` sehingga nilai klaim IDRX tiap merchant bertumbuh otomatis.
     * @param amount Jumlah `MockIDRX` yield yang ditransfer dari dompet strategist ke vault.
     */
    function distributeYield(uint256 amount) external onlyRole(STRATEGIST_ROLE) nonReentrant {
        if (amount == 0) revert ZeroYieldAmount();
        if (totalSupply() == 0) revert EmptyVaultCannotDistributeYield();

        uint64 duration = yieldVestingDuration;
        if (duration > 0) {
            uint256 carryOver = unvestedYield();
            vestingAnchorAmount = carryOver + amount;
            vestingEndTimestamp = uint64(block.timestamp) + duration;
        }

        totalYieldDistributed += amount;
        lastYieldDistributionTimestamp = block.timestamp;

        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);

        emit YieldDistributed(msg.sender, amount, totalAssets(), block.timestamp);
    }

    /**
     * @notice Mengatur durasi linear vesting yield untuk proteksi anti-MEV sandwich.
     * @param newDuration Durasi dalam detik (`0` untuk akrual instan pada pengujian, mis. `1 days` untuk produksi).
     */
    function setYieldVestingDuration(uint64 newDuration) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newDuration > MAX_VESTING_DURATION) {
            revert VestingDurationTooLong(newDuration, MAX_VESTING_DURATION);
        }
        // Realisasikan sisa unvested sebelumnya bila durasi diubah menjadi 0
        if (newDuration == 0) {
            vestingAnchorAmount = 0;
            vestingEndTimestamp = 0;
        }
        uint64 previous = yieldVestingDuration;
        yieldVestingDuration = newDuration;
        emit YieldVestingDurationUpdated(previous, newDuration);
    }

    /**
     * @notice Menghentikan sementara penerimaan deposit/mint baru dalam kondisi darurat.
     */
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /**
     * @notice Membuka kembali penerimaan deposit/mint.
     */
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // =============================================================
    //                      ERC-4626 OVERRIDES
    // =============================================================

    /**
     * @notice Menghitung porsi yield yang masih dikunci dalam jadwal linear vesting.
     */
    function unvestedYield() public view returns (uint256) {
        uint64 duration = yieldVestingDuration;
        if (duration == 0) return 0;
        uint64 end = vestingEndTimestamp;
        if (block.timestamp >= end) return 0;
        return Math.mulDiv(vestingAnchorAmount, end - block.timestamp, duration);
    }

    /**
     * @notice Total aset efektif milik pemegang share (saldo fisik dikurangi yield yang belum vest).
     */
    function totalAssets() public view override returns (uint256) {
        uint256 rawBalance = super.totalAssets();
        uint256 lockedYield = unvestedYield();
        return rawBalance > lockedYield ? rawBalance - lockedYield : 0;
    }

    /**
     * @notice Mengembalikan `0` saat kontrak di-pause sesuai spesifikasi standar ERC-4626.
     */
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (paused()) return 0;
        return super.maxDeposit(receiver);
    }

    /**
     * @notice Mengembalikan `0` saat kontrak di-pause sesuai spesifikasi standar ERC-4626.
     */
    function maxMint(address receiver) public view override returns (uint256) {
        if (paused()) return 0;
        return super.maxMint(receiver);
    }

    /**
     * @dev Menambahkan virtual shares offset `10^3` untuk menangkal serangan donasi/inflasi ERC-4626.
     */
    function _decimalsOffset() internal pure override returns (uint8) {
        return 3;
    }

    /**
     * @dev Memastikan deposit baru tertolak saat `paused()`, termasuk edge case `assets == 0`,
     *      serta dilindungi dari reentrancy lintas kontrak via `ReentrancyGuardTransient`.
     */
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares)
        internal
        override
        whenNotPaused
        nonReentrant
    {
        super._deposit(caller, receiver, assets, shares);
    }

    /**
     * @dev Penarikan (`withdraw`/`redeem`) sengaja TIDAK diberi `whenNotPaused` agar merchant
     *      selalu dapat menarik tabungan mereka secara non-kustodial kapan pun dibutuhkan.
     */
    function _withdraw(
        address caller,
        address receiver,
        address owner,
        uint256 assets,
        uint256 shares
    ) internal override nonReentrant {
        super._withdraw(caller, receiver, owner, assets, shares);
    }
}
