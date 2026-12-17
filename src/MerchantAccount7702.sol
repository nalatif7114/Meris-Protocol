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

/// @notice EIP-7702 account implementation for MSME merchant EOAs with ERC-7201 namespaced storage,
///         atomic 3-way QRIS settlement (`20%` OpEx, `79.5%` ERC-4626 yield vault, `0.5%` tax escrow),
///         dynamic OpEx cap auto-sweep, cash-flow credit scoring (`0-1000`), and `15%` loan auto-repayment.
contract MerchantAccount7702 is ReentrancyGuardTransient, IMerchantCreditScoring {
    using SafeERC20 for IERC20;

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant TAX_BPS = 50;
    uint256 public constant SAVINGS_BPS = 7_950;
    uint256 public constant OPERATIONAL_BPS = 2_000;
    uint256 public constant AUTO_REPAY_BPS = 1_500;
    uint256 public constant MAX_CREDIT_VOLUME_BPS = 3_000;
    uint16 public constant MIN_ELIGIBLE_CREDIT_SCORE = 400;
    uint256 public constant MIN_SPLIT_AMOUNT = 200;

    bytes32 private constant MERCHANT_ACCOUNT_STORAGE_LOCATION =
        0xc73f0202155b75c00eff342c9787ac9442656455cf8c5fa340f23a360bc89e00;

    /// @notice ERC-7201 slot for `"meris.storage.MerchantAccount7702"` (`keccak256(abi.encode(uint256(keccak256(id)) - 1)) & ~bytes32(uint256(0xff))`).
    bytes32 public constant ERC7201_STORAGE_SLOT = MERCHANT_ACCOUNT_STORAGE_LOCATION;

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

    /// @notice Singleton implementation address used to block direct non-delegated calls (`address(this) == IMPLEMENTATION`).
    address public immutable IMPLEMENTATION;
    address public immutable PROTOCOL_DEPLOYER;
    IERC20 public immutable IDRX;
    TaxEscrowVault public immutable TAX_VAULT;
    IERC4626 public immutable SAVINGS_VAULT;

    /// @custom:storage-location erc7201:meris.storage.MerchantAccount7702
    struct MerchantAccountStorage {
        bool initialized;
        uint64 relayerExpiry;
        address owner;
        address authorizedRelayer;
        bool autoSweepEnabled;
        uint256 sigNonce;
        uint256 totalGrossProcessed;
        uint256 totalTaxEscrowed;
        uint256 totalSavingsDeposited;
        uint256 opexCapIDR;
        uint256 settlementCount;
        uint256 totalSweptToVaultIDR;
        uint256 totalLoanRepaidIDR;
        address protocolCreditLine;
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

    modifier onlyDelegated() {
        if (address(this) == IMPLEMENTATION) revert DirectImplementationCallForbidden();
        _;
    }

    modifier onlyOwner() {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        if (msg.sender != _resolveOwner($)) revert UnauthorizedNotOwner(msg.sender);
        _;
    }

    modifier onlyRelayerOrOwner() {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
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

    /// @notice Wires `MerchantCreditLine` on the `IMPLEMENTATION` singleton (`PROTOCOL_DEPLOYER` only).
    function setProtocolCreditLine(address creditLine_) external {
        if (address(this) != IMPLEMENTATION) revert MustCallOnImplementationSingleton();
        if (msg.sender != PROTOCOL_DEPLOYER) revert UnauthorizedProtocolDeployer(msg.sender);
        if (creditLine_ == address(0)) revert ZeroAddress();

        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        $.protocolCreditLine = creditLine_;
        emit ProtocolCreditLineConfigured(creditLine_);
    }

    /// @notice Returns the active `MerchantCreditLine` registered on the protocol singleton.
    function activeCreditLine() public view returns (address) {
        if (address(this) == IMPLEMENTATION) {
            return _getMerchantAccountStorage().protocolCreditLine;
        }
        return MerchantAccount7702(payable(IMPLEMENTATION)).activeCreditLine();
    }

    /// @notice Wires `KoraSwapRouter` on the `IMPLEMENTATION` singleton (`PROTOCOL_DEPLOYER` only).
    function setProtocolSwapRouter(address swapRouter_) external {
        if (address(this) != IMPLEMENTATION) revert MustCallOnImplementationSingleton();
        if (msg.sender != PROTOCOL_DEPLOYER) revert UnauthorizedProtocolDeployer(msg.sender);
        if (swapRouter_ == address(0)) revert ZeroAddress();

        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        $.protocolSwapRouter = swapRouter_;
        emit ProtocolSwapRouterConfigured(swapRouter_);
    }

    /// @notice Returns the active `KoraSwapRouter` registered on the protocol singleton.
    function activeSwapRouter() public view returns (address) {
        if (address(this) == IMPLEMENTATION) {
            return _getMerchantAccountStorage().protocolSwapRouter;
        }
        return MerchantAccount7702(payable(IMPLEMENTATION)).activeSwapRouter();
    }

    /// @notice Initializes a delegated EOA when called directly by the EOA itself (`msg.sender == address(this)`).
    function initialize(address relayer_, uint64 expiry_) external onlyDelegated {
        if (msg.sender != address(this)) revert OnlySelfEOACanInitialize(msg.sender);

        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        if ($.initialized) revert AlreadyInitialized();

        $.initialized = true;
        $.owner = address(this);
        $.authorizedRelayer = relayer_;
        $.relayerExpiry = expiry_;

        emit MerchantAccountInitialized(address(this), address(this), relayer_, expiry_);
    }

    /// @notice Permissionlessly materializes default self-ownership (`owner = address(this)`) inside a Type `0x04` tx.
    function activateSelfService() external onlyDelegated {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        if (!$.initialized) {
            $.initialized = true;
            $.owner = address(this);
            emit MerchantAccountInitialized(address(this), address(this), address(0), 0);
        }
    }

    /// @notice Gasless EIP-712 onboarding setting `owner_` and session `relayer_` in a single Type `0x04` transaction.
    /// @param owner_ Vault owner (`address(0)` or `address(this)` defaults to self-owned EOA).
    /// @param relayer_ Relayer authorized to trigger split settlement.
    /// @param expiry_ Relayer session expiration (`0` for non-expiring until revoked).
    /// @param deadline EIP-712 signature expiration timestamp.
    /// @param merchantSignature ECDSA signature from the current EOA owner.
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

        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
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

    /// @notice Gaslessly authorizes `relayer_` via EIP-712 and immediately executes the 3-way split.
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
        MerchantAccountStorage storage $ = _validateAndApplySessionSig(relayer_, expiry_, deadline, merchantSignature);
        SplitOutcome memory out = _executeSplit(amount, $);
        return (out.taxAmount, out.savingsAmount + out.sweptToVaultAmount, out.operationalAmount, out.sharesMinted);
    }

    /// @notice Gaslessly authorizes `relayer_` via EIP-712 and executes full Stage 5 settlement returning `SplitOutcome`.
    function initializeAndSplitSettlementWithSig(
        uint256 amount,
        address relayer_,
        uint64 expiry_,
        uint256 deadline,
        bytes calldata merchantSignature
    ) external onlyDelegated nonReentrant returns (SplitOutcome memory outcome) {
        MerchantAccountStorage storage $ = _validateAndApplySessionSig(relayer_, expiry_, deadline, merchantSignature);
        return _executeSplit(amount, $);
    }

    /// @notice Splits `amount` of `IDRX` held in the delegated merchant EOA (Stage 1-4 return tuple).
    function executeAutoSplit(uint256 amount)
        external
        onlyDelegated
        onlyRelayerOrOwner
        nonReentrant
        returns (uint256 taxAmount, uint256 savingsAmount, uint256 operationalAmount, uint256 sharesMinted)
    {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        SplitOutcome memory out = _executeSplit(amount, $);
        return (out.taxAmount, out.savingsAmount + out.sweptToVaultAmount, out.operationalAmount, out.sharesMinted);
    }

    /// @notice Executes `15%` loan auto-repayment (when active debt exists), `0.5% / 79.5% / 20%` vault split,
    ///         and dynamic OpEx cap auto-sweep into `IDRXSavingsVault`.
    function executeSplitSettlement(uint256 amount)
        external
        onlyDelegated
        onlyRelayerOrOwner
        nonReentrant
        returns (SplitOutcome memory outcome)
    {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        return _executeSplit(amount, $);
    }

    /// @notice Pulls `amount` of new `IDRX` from `msg.sender` and atomically settles ONLY that incoming amount,
    ///         preserving pre-existing liquid OpEx balances without requiring session-key pre-registration.
    function settleIncomingIDRX(uint256 amount, bytes32 qrisReferenceId)
        external
        onlyDelegated
        nonReentrant
        returns (SplitOutcome memory outcome)
    {
        if (amount < MIN_SPLIT_AMOUNT) revert AmountTooSmall(amount, MIN_SPLIT_AMOUNT);
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        IDRX.safeTransferFrom(msg.sender, address(this), amount);
        emit IncomingQRISSettled(address(this), msg.sender, amount, qrisReferenceId);
        return _executeSplit(amount, $);
    }

    /// @notice Configures the liquid OpEx ceiling (`opexCapIDR_`) and `autoSweepEnabled_` flag (`onlyOwner`).
    function configureSweep(uint256 opexCapIDR_, bool autoSweepEnabled_) external onlyDelegated onlyOwner {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        if (!$.initialized) {
            $.initialized = true;
            $.owner = address(this);
        }
        $.opexCapIDR = opexCapIDR_;
        $.autoSweepEnabled = autoSweepEnabled_;
        emit SweepRulesConfigured(address(this), opexCapIDR_, autoSweepEnabled_);
    }

    /// @notice Gaslessly updates `opexCapIDR_` and `autoSweepEnabled_` using an EIP-712 owner signature.
    function configureSweepWithSig(
        uint256 opexCapIDR_,
        bool autoSweepEnabled_,
        uint256 deadline,
        bytes calldata merchantSignature
    ) external onlyDelegated nonReentrant {
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);

        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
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

    /// @notice Transfers `amount` of liquid operational `IDRX` to `to` (`onlyOwner`).
    function withdrawOperational(address to, uint256 amount) external onlyDelegated onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        IDRX.safeTransfer(to, amount);
        emit OperationalFundsWithdrawn(address(this), to, amount);
    }

    /// @notice Transfers `amount` of native ETH held by the delegated EOA to `to` (`onlyOwner`).
    function withdrawNativeETH(address payable to, uint256 amount) external onlyDelegated onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        (bool success,) = to.call{value: amount}("");
        if (!success) revert ETHTransferFailed();
        emit NativeETHWithdrawn(address(this), to, amount);
    }

    function setAuthorizedRelayer(address newRelayer, uint64 expiry) external onlyDelegated onlyOwner {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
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
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        address previous = $.authorizedRelayer;
        $.authorizedRelayer = address(0);
        $.relayerExpiry = 0;
        emit AuthorizedRelayerUpdated(address(this), previous, address(0), 0);
    }

    function transferOwnership(address newOwner) external onlyDelegated onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        address previousOwner = _resolveOwner($);
        $.initialized = true;
        $.owner = newOwner;
        emit OwnershipTransferred(address(this), previousOwner, newOwner);
    }

    function owner() external view returns (address) {
        return _resolveOwner(_getMerchantAccountStorage());
    }

    function getRelayerConfig() external view returns (address relayer, uint64 expiry, bool initialized) {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        return ($.authorizedRelayer, $.relayerExpiry, $.initialized);
    }

    function getSweepConfig()
        external
        view
        returns (uint256 opexCapIDR, bool autoSweepEnabled, uint256 totalSweptToVaultIDR, uint256 totalLoanRepaidIDR)
    {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        return ($.opexCapIDR, $.autoSweepEnabled, $.totalSweptToVaultIDR, $.totalLoanRepaidIDR);
    }

    function getAccountingStats()
        external
        view
        returns (uint256 grossProcessed, uint256 taxEscrowed, uint256 savingsDeposited, uint256 nonce)
    {
        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        return ($.totalGrossProcessed, $.totalTaxEscrowed, $.totalSavingsDeposited, $.sigNonce);
    }

    /// @notice Computes the on-chain credit score (`0-1000`) and `maxCreditLimitIDR` (`30%` of verified volume
    ///         scaled by tax compliance). Safe to call on `IMPLEMENTATION` or directly on a delegated `merchant`.
    function getCreditProfile(address merchant) external view override returns (CreditProfile memory profile) {
        if (merchant == address(0)) return profile;

        if (merchant != address(this)) {
            // Verify EIP-7702 delegation designator `0xef0100 || IMPLEMENTATION` (23 bytes) before forwarding.
            bytes memory expectedCode = abi.encodePacked(hex"ef0100", IMPLEMENTATION);
            if (merchant.code.length != 23 || keccak256(merchant.code) != keccak256(expectedCode)) {
                return profile;
            }
            return MerchantAccount7702(payable(merchant)).getCreditProfile(merchant);
        }

        if (address(this) == IMPLEMENTATION) {
            return profile;
        }

        MerchantAccountStorage storage $ = _getMerchantAccountStorage();
        uint256 volume = $.totalGrossProcessed;
        uint256 count = $.settlementCount;
        uint256 taxPaid = $.totalTaxEscrowed;

        profile.totalVolumeIDR = volume;
        profile.settlementCount = count;
        profile.totalTaxPaidIDR = taxPaid;

        if (volume == 0 || count == 0) {
            return profile;
        }

        // 42 bps tax compliance benchmark accommodates 15% pre-split debt repayment ahead of the 50 bps tax slice.
        uint256 benchmarkTax = Math.mulDiv(volume, 42, BPS_DENOMINATOR);
        uint256 complianceBps = benchmarkTax == 0 || taxPaid >= benchmarkTax
            ? BPS_DENOMINATOR
            : Math.mulDiv(taxPaid, BPS_DENOMINATOR, benchmarkTax);
        if (complianceBps > BPS_DENOMINATOR) complianceBps = BPS_DENOMINATOR;
        profile.taxComplianceBps = complianceBps;

        uint256 volumeBase = volume >= 50_000e18 ? 150 : Math.mulDiv(volume, 150, 50_000e18);
        uint256 volumeRamp = Math.mulDiv(volume, 300, 1_000_000e18);
        if (volumeRamp > 300) volumeRamp = 300;
        uint256 volumePoints = volumeBase + volumeRamp;

        uint256 frequencyPoints = count * 50;
        if (frequencyPoints > 250) frequencyPoints = 250;

        uint256 taxPoints = Math.mulDiv(300, complianceBps, BPS_DENOMINATOR);

        uint256 rawScore = volumePoints + frequencyPoints + taxPoints;
        if (rawScore > 1000) rawScore = 1000;

        profile.creditScore = uint16(rawScore);
        profile.eligible = rawScore >= MIN_ELIGIBLE_CREDIT_SCORE;

        if (profile.eligible) {
            uint256 baseLimit = Math.mulDiv(volume, MAX_CREDIT_VOLUME_BPS, BPS_DENOMINATOR);
            profile.maxCreditLimitIDR = Math.mulDiv(baseLimit, complianceBps, BPS_DENOMINATOR);
        }
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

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

    function _validateAndApplySessionSig(
        address relayer_,
        uint64 expiry_,
        uint256 deadline,
        bytes calldata merchantSignature
    ) private returns (MerchantAccountStorage storage $) {
        if (relayer_ == address(0)) revert ZeroAddress();
        if (msg.sender != relayer_) revert UnauthorizedSplitExecutor(msg.sender);
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);
        if (expiry_ != 0 && block.timestamp > expiry_) revert RelayerSessionExpired(expiry_, block.timestamp);

        $ = _getMerchantAccountStorage();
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

    function _executeSplit(uint256 amount, MerchantAccountStorage storage $) private returns (SplitOutcome memory out) {
        if (amount < MIN_SPLIT_AMOUNT) revert AmountTooSmall(amount, MIN_SPLIT_AMOUNT);

        if (!$.initialized) {
            $.initialized = true;
            $.owner = address(this);
            emit MerchantAccountInitialized(address(this), address(this), $.authorizedRelayer, $.relayerExpiry);
        }

        uint256 balanceBefore = IDRX.balanceOf(address(this));
        if (balanceBefore < amount) revert InsufficientIDRXBalance(balanceBefore, amount);

        // Pre-existing liquid OpEx in the EOA prior to this incoming settlement amount.
        uint256 preExistingOpEx = balanceBefore - amount;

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

        out.taxAmount = Math.mulDiv(distributable, TAX_BPS, BPS_DENOMINATOR);
        out.savingsAmount = Math.mulDiv(distributable, SAVINGS_BPS, BPS_DENOMINATOR);
        out.operationalAmount = distributable - out.taxAmount - out.savingsAmount;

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

        $.totalGrossProcessed += amount;
        $.totalTaxEscrowed += out.taxAmount;
        $.totalSavingsDeposited += totalVaultDeposit;
        $.totalSweptToVaultIDR += out.sweptToVaultAmount;
        unchecked {
            $.settlementCount += 1;
        }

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

    function _resolveOwner(MerchantAccountStorage storage $) private view returns (address) {
        return $.initialized ? $.owner : address(this);
    }

    function _getMerchantAccountStorage() private pure returns (MerchantAccountStorage storage $) {
        assembly {
            $.slot := MERCHANT_ACCOUNT_STORAGE_LOCATION
        }
    }
}
