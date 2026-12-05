// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/**
 * @title TaxEscrowVault
 * @author Kora-PayFi Engineering
 * @notice Brankas escrow otomatis potongan PPh Final UMKM 0,5% (PP 55/2022) dengan monthly time-lock 30 hari.
 * @dev Desain Keamanan (Anti Lock-Reset DoS):
 *      Alih-alih menggunakan satu variabel `unlockTimestamp` global per merchant (yang akan terus ter-reset
 *      setiap kali ada transaksi QRIS harian sehingga dana terkunci selamanya / rentan griefing attack),
 *      kontrak ini mengelompokkan akrual pajak ke dalam siklus masa pajak 30 hari (`TaxCycle`).
 *      - Pembayaran pertama membuka siklus aktif dengan `unlockTimestamp = block.timestamp + 30 days`.
 *      - Pembayaran berikutnya dalam jendela 30 hari yang sama terakumulasi ke siklus tersebut TANPA
 *        mengundurkan `unlockTimestamp`.
 *      - Setelah siklus jatuh tempo (`block.timestamp >= unlockTimestamp`), dana siklus tersebut siap di-settle
 *        untuk pelaporan SPT, sementara pembayaran baru otomatis membuka siklus bulan berikutnya.
 */
contract TaxEscrowVault is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // =============================================================
    //                           CONSTANTS
    // =============================================================

    /// @notice Periode penguncian masa pajak bulanan (30 hari kalender).
    uint256 public constant TAX_LOCK_DURATION = 30 days;

    /// @notice Tarif referensi PPh Final UMKM sesuai PP 55/2022: 0,5% = 50 bps.
    uint256 public constant UMKM_TAX_BPS = 50;

    // =============================================================
    //                           IMMUTABLES
    // =============================================================

    /// @notice Token pembayaran pajak (MockIDRX).
    IERC20 public immutable IDRX;

    // =============================================================
    //                             TYPES
    // =============================================================

    /**
     * @notice Struktur data per siklus masa pajak 30 hari milik merchant.
     * @param amount Akumulasi dana pajak IDRX pada siklus ini.
     * @param startTimestamp Waktu pembukaan siklus pajak.
     * @param unlockTimestamp Waktu jatuh tempo di mana dana dapat ditarik untuk SPT.
     * @param settled Status apakah dana siklus ini sudah dicairkan.
     */
    struct TaxCycle {
        uint256 amount;
        uint64 startTimestamp;
        uint64 unlockTimestamp;
        bool settled;
    }

    // =============================================================
    //                            STORAGE
    // =============================================================

    /// @notice Jumlah total siklus masa pajak yang pernah dibuat untuk suatu merchant.
    mapping(address merchant => uint256 count) public merchantCycleCount;

    /// @notice Indeks siklus tertua yang belum di-settle oleh merchant (optimasi gas iterasi).
    mapping(address merchant => uint256 cycleId) public nextUnsettledCycle;

    /// @notice Data detail per siklus pajak untuk masing-masing merchant.
    mapping(address merchant => mapping(uint256 cycleId => TaxCycle cycle)) public taxCycles;

    /// @notice Dompet khusus settlement pajak milik merchant (opsional; default kembali ke alamat `merchant`).
    mapping(address merchant => address wallet) public taxSettlementWallet;

    /// @notice Total saldo pajak merchant yang saat ini masih berada di dalam brankas escrow.
    mapping(address merchant => uint256 balance) public merchantLockedBalance;

    /// @notice Total historis pajak merchant yang telah berhasil di-settle untuk SPT.
    mapping(address merchant => uint256 totalSettled) public merchantTotalSettled;

    // =============================================================
    //                            EVENTS
    // =============================================================

    /**
     * @notice Dipancarkan setiap kali potongan pajak 0,5% masuk ke brankas escrow merchant.
     * @param merchant Alamat EOA merchant wajib pajak.
     * @param amount Nominal potongan pajak yang disetorkan pada transaksi ini.
     * @param unlockTimestamp Timestamp kapan masa pajak siklus aktif ini dapat dicairkan.
     */
    event TaxAccrued(address indexed merchant, uint256 amount, uint256 unlockTimestamp);

    /**
     * @notice Dipancarkan ketika pajak yang telah melewati masa 30 hari dicairkan untuk pembayaran SPT.
     * @param merchant Alamat EOA merchant wajib pajak.
     * @param settlementRecipient Alamat dompet tujuan penerimaan dana settlement pajak.
     * @param amount Nominal pajak yang dicairkan.
     * @param cycleId ID siklus masa pajak yang diselesaikan.
     */
    event TaxSettled(
        address indexed merchant,
        address indexed settlementRecipient,
        uint256 amount,
        uint256 indexed cycleId
    );

    /**
     * @notice Dipancarkan ketika merchant memperbarui alamat dompet settlement pajak.
     */
    event TaxSettlementWalletUpdated(
        address indexed merchant,
        address indexed previousWallet,
        address indexed newWallet
    );

    // =============================================================
    //                            ERRORS
    // =============================================================

    error ZeroAddress();
    error ZeroAmount();
    error InvalidCycleId(uint256 cycleId);
    error CycleAlreadySettled(uint256 cycleId);
    error TaxStillLocked(uint256 unlockTimestamp, uint256 currentTimestamp);
    error UnauthorizedSettlementCaller(address caller);
    error NothingToSettle();

    // =============================================================
    //                          CONSTRUCTOR
    // =============================================================

    /**
     * @param idrx_ Alamat kontrak token `MockIDRX`.
     */
    constructor(address idrx_) {
        if (idrx_ == address(0)) revert ZeroAddress();
        IDRX = IERC20(idrx_);
    }

    // =============================================================
    //                       EXTERNAL FUNCTIONS
    // =============================================================

    /**
     * @notice Menyetorkan potongan PPh Final UMKM atas nama `merchant` ke dalam siklus time-lock 30 hari.
     * @dev Dipanggil secara atomik oleh `MerchantAccount7702.executeAutoSplit`.
     * @param merchant Alamat EOA merchant pemilik dana pajak.
     * @param amount Jumlah IDRX yang dikunci di brankas pajak.
     * @return cycleId ID siklus masa pajak tempat dana dicatatkan.
     * @return unlockTimestamp Timestamp pembukaan kunci untuk siklus tersebut.
     */
    function accrueTax(address merchant, uint256 amount)
        external
        nonReentrant
        returns (uint256 cycleId, uint256 unlockTimestamp)
    {
        if (merchant == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 count = merchantCycleCount[merchant];

        if (count == 0) {
            cycleId = 0;
            unlockTimestamp = _openNewCycle(merchant, cycleId, amount);
            merchantCycleCount[merchant] = 1;
        } else {
            uint256 latestId = count - 1;
            TaxCycle storage latestCycle = taxCycles[merchant][latestId];

            // Jika siklus terakhir sudah di-settle atau sudah jatuh tempo (>= unlockTimestamp),
            // buka siklus masa pajak 30 hari baru agar dana bulan lalu tetap langsung bisa ditarik.
            if (latestCycle.settled || block.timestamp >= latestCycle.unlockTimestamp) {
                cycleId = count;
                unlockTimestamp = _openNewCycle(merchant, cycleId, amount);
                merchantCycleCount[merchant] = count + 1;
            } else {
                cycleId = latestId;
                latestCycle.amount += amount;
                unlockTimestamp = latestCycle.unlockTimestamp;
            }
        }

        merchantLockedBalance[merchant] += amount;

        IDRX.safeTransferFrom(msg.sender, address(this), amount);

        emit TaxAccrued(merchant, amount, unlockTimestamp);
    }

    /**
     * @notice Mencairkan dana pajak dari satu siklus spesifik setelah time-lock 30 hari berakhir.
     * @dev Hanya dapat dipanggil oleh `merchant` itu sendiri atau `taxSettlementWallet` resmi miliknya.
     *      Dana selalu dikirim ke tujuan settlement resmi (`taxSettlementWallet` atau `merchant`).
     * @param merchant Alamat EOA merchant.
     * @param cycleId ID siklus masa pajak yang ingin dicairkan.
     * @return settledAmount Nominal IDRX yang berhasil dicairkan.
     */
    function settleTax(address merchant, uint256 cycleId)
        external
        nonReentrant
        returns (uint256 settledAmount)
    {
        _validateSettlementCaller(merchant);

        uint256 count = merchantCycleCount[merchant];
        if (cycleId >= count) revert InvalidCycleId(cycleId);

        TaxCycle storage cycle = taxCycles[merchant][cycleId];
        if (cycle.settled) revert CycleAlreadySettled(cycleId);
        if (block.timestamp < cycle.unlockTimestamp) {
            revert TaxStillLocked(cycle.unlockTimestamp, block.timestamp);
        }

        settledAmount = cycle.amount;
        cycle.settled = true;
        merchantLockedBalance[merchant] -= settledAmount;
        merchantTotalSettled[merchant] += settledAmount;

        if (cycleId == nextUnsettledCycle[merchant]) {
            _advanceUnsettledPointer(merchant, count);
        }

        address recipient = resolveSettlementRecipient(merchant);
        IDRX.safeTransfer(recipient, settledAmount);

        emit TaxSettled(merchant, recipient, settledAmount, cycleId);
    }

    /**
     * @notice Mencairkan seluruh siklus pajak merchant yang telah jatuh tempo sekaligus (batch SPT bulanan).
     * @param merchant Alamat EOA merchant.
     * @param maxCycles Batas maksimum siklus yang diproses dalam 1 transaksi untuk keamanan batas gas blok.
     * @return totalPayout Akumulasi IDRX yang berhasil dicairkan dari seluruh siklus jatuh tempo.
     */
    function settleAllMaturedTax(address merchant, uint256 maxCycles)
        external
        nonReentrant
        returns (uint256 totalPayout)
    {
        _validateSettlementCaller(merchant);
        if (maxCycles == 0) revert ZeroAmount();

        uint256 count = merchantCycleCount[merchant];
        uint256 cursor = nextUnsettledCycle[merchant];
        uint256 processed = 0;
        address recipient = resolveSettlementRecipient(merchant);

        while (cursor < count && processed < maxCycles) {
            TaxCycle storage cycle = taxCycles[merchant][cursor];
            if (!cycle.settled) {
                if (block.timestamp < cycle.unlockTimestamp) {
                    // Karena siklus selalu terurut kronologis, siklus setelahnya pasti belum jatuh tempo.
                    break;
                }
                uint256 amount = cycle.amount;
                cycle.settled = true;
                totalPayout += amount;
                emit TaxSettled(merchant, recipient, amount, cursor);
            }
            unchecked {
                ++cursor;
                ++processed;
            }
        }

        if (totalPayout == 0) revert NothingToSettle();

        nextUnsettledCycle[merchant] = cursor;
        merchantLockedBalance[merchant] -= totalPayout;
        merchantTotalSettled[merchant] += totalPayout;

        IDRX.safeTransfer(recipient, totalPayout);
    }

    /**
     * @notice Mengatur alamat dompet settlement pajak khusus (misal dompet bendahara/PJAP pajak merchant).
     * @dev Hanya `msg.sender` (EOA merchant itu sendiri) yang berhak mengubah dompet tujuan pajaknya.
     * @param newSettlementWallet Alamat dompet tujuan baru (`address(0)` dilarang; gunakan alamat merchant untuk reset).
     */
    function setTaxSettlementWallet(address newSettlementWallet) external {
        if (newSettlementWallet == address(0)) revert ZeroAddress();
        address previous = taxSettlementWallet[msg.sender];
        taxSettlementWallet[msg.sender] = newSettlementWallet;
        emit TaxSettlementWalletUpdated(msg.sender, previous, newSettlementWallet);
    }

    // =============================================================
    //                         VIEW FUNCTIONS
    // =============================================================

    /**
     * @notice Mengembalikan alamat penerima settlement pajak aktif untuk suatu merchant.
     */
    function resolveSettlementRecipient(address merchant) public view returns (address) {
        address customWallet = taxSettlementWallet[merchant];
        return customWallet == address(0) ? merchant : customWallet;
    }

    /**
     * @notice Mengembalikan nominal pajak merchant yang sudah melewati 30 hari dan siap ditarik saat ini.
     */
    function claimableTaxBalance(address merchant) external view returns (uint256 claimable) {
        uint256 count = merchantCycleCount[merchant];
        for (uint256 i = nextUnsettledCycle[merchant]; i < count; ++i) {
            TaxCycle storage cycle = taxCycles[merchant][i];
            if (!cycle.settled && block.timestamp >= cycle.unlockTimestamp) {
                claimable += cycle.amount;
            }
        }
    }

    // =============================================================
    //                       INTERNAL HELPERS
    // =============================================================

    function _openNewCycle(address merchant, uint256 cycleId, uint256 amount)
        private
        returns (uint256 unlockTimestamp)
    {
        unlockTimestamp = block.timestamp + TAX_LOCK_DURATION;
        taxCycles[merchant][cycleId] = TaxCycle({
            amount: amount,
            startTimestamp: uint64(block.timestamp),
            unlockTimestamp: uint64(unlockTimestamp),
            settled: false
        });
    }

    function _validateSettlementCaller(address merchant) private view {
        address designatedWallet = taxSettlementWallet[merchant];
        bool isMerchant = msg.sender == merchant;
        bool isDesignatedWallet = designatedWallet != address(0) && msg.sender == designatedWallet;
        if (!isMerchant && !isDesignatedWallet) {
            revert UnauthorizedSettlementCaller(msg.sender);
        }
    }

    function _advanceUnsettledPointer(address merchant, uint256 totalCount) private {
        uint256 cursor = nextUnsettledCycle[merchant];
        while (cursor < totalCount && taxCycles[merchant][cursor].settled) {
            unchecked {
                ++cursor;
            }
        }
        nextUnsettledCycle[merchant] = cursor;
    }
}
