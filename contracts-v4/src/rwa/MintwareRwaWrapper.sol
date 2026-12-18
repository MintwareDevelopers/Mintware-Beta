// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Issuer-cooperative claim: 1:1 while healthy, pro rata after loss. Open secondary transfers do not remove legal restrictions.
/// @dev Only non-rebasing, non-taxed assets with reviewed control selectors are supported.
/// Zero selectors explicitly mean the dossier establishes that the control does not exist.
contract MintwareRwaWrapper is ERC20, ReentrancyGuard {
    using SafeERC20 for IERC20;
    enum RedemptionMode { Sync, Async }
    RedemptionMode public immutable redemptionMode;
    struct RedeemQueue { uint256 pending; uint256 shares; uint256 assets; }
    mapping(address => RedeemQueue) private queues;
    mapping(address => mapping(address => bool)) public isOperator;
    uint256 public totalPendingShares;
    uint256 public totalClaimableShares;
    uint256 public claimableReserve;
    bool public requestsPaused;
    error AsyncOnly();
    error AsyncPreview();
    error InvalidAmount();
    event OperatorSet(address indexed controller, address indexed operator, bool approved);
    event RedeemRequest(address indexed controller, address indexed owner, uint256 indexed requestId, address sender, uint256 shares);
    event RedeemFulfilled(address indexed controller, uint256 shares, uint256 assets);
    event RedeemCancelled(address indexed controller, uint256 shares);
    event RequestsPaused(bool paused);

    uint256 public constant TIMELOCK = 48 hours;
    IERC20 public immutable underlying;
    uint8 private immutable precision;
    bytes4 public immutable pauseSelector;
    bytes4 public immutable freezeSelector;
    bool public immutable freezeEnabled;
    struct Admission {
        bool expectedNonRebasing;
        address feeSink;
        bytes4 verifiedSelector; // bool(address), exposed by the underlying
        bytes4 transferSelector; // bool(address,address,uint256)
        bytes4 rebaseSelector; // bool(): true means unsupported rebasing
    }
    address public immutable feeSink;
    bytes4 public immutable verifiedSelector;
    bytes4 public immutable transferSelector;
    bytes4 public immutable rebaseSelector;
    error UnsupportedRebasing();
    error UnderlyingIneligible(address account);
    error UnderlyingTransferDenied();
    event BackingShortfall(uint256 backing, uint256 supply);
    event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares);
    event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares);
    event Recovered(address indexed sink, uint256 shares);
    address public issuer;
    address public pendingIssuer;
    uint256 public pendingIssuerEta;
    uint256 public issuerEpoch;
    mapping(address => bool) public approved;
    mapping(address => uint256) public pendingAdditionEta;
    mapping(address => uint256) public additionEpoch;
    mapping(address => bool) public frozen;

    error Unauthorized();
    error InvalidAddress();
    error TimelockActive();
    error NothingPending();
    error UnderlyingPaused();
    error UnderlyingFrozen(address account);
    error ControlUnavailable(bytes4 selector);
    error InexactTransfer();
    error BackingDeficit();
    error FreezeDisabled();
    error WrapperFrozen(address account);
    event AdditionProposed(address indexed account, uint256 eta, uint256 epoch);
    event ApprovalSet(address indexed account, bool approved);
    event IssuerProposed(address indexed issuer, uint256 eta);
    event IssuerChanged(address indexed issuer, uint256 epoch);
    event FreezeSet(address indexed account, bool frozen);

    constructor(address asset, address issuer_, bytes4 pause_, bytes4 freeze_, bool enableFreeze, Admission memory admission, RedemptionMode mode)
        ERC20(string.concat("w", IERC20Metadata(asset).name()), string.concat("w", IERC20Metadata(asset).symbol()))
    {
        if (asset.code.length == 0 || issuer_ == address(0)) revert InvalidAddress();
        if (enableFreeze && freeze_ == bytes4(0)) revert FreezeDisabled();
        if (!admission.expectedNonRebasing) revert UnsupportedRebasing();
        if (admission.feeSink == address(0) || admission.feeSink == address(this)) revert InvalidAddress();
        redemptionMode = mode;
        underlying = IERC20(asset);
        feeSink = admission.feeSink;
        verifiedSelector = admission.verifiedSelector;
        transferSelector = admission.transferSelector;
        rebaseSelector = admission.rebaseSelector;
        _nonRebasing();
        precision = IERC20Metadata(asset).decimals();
        issuer = issuer_;
        pauseSelector = pause_;
        freezeSelector = freeze_;
        freezeEnabled = enableFreeze;
    }

    modifier onlyIssuer() { if (msg.sender != issuer) revert Unauthorized(); _; }
    modifier onlyApproved() { if (!approved[msg.sender]) revert Unauthorized(); _; }
    function decimals() public view override returns (uint8) { return precision; }

    function proposeAddition(address account) external onlyIssuer {
        if (account == address(0) || account == address(this)) revert InvalidAddress();
        pendingAdditionEta[account] = block.timestamp + TIMELOCK;
        additionEpoch[account] = issuerEpoch;
        emit AdditionProposed(account, pendingAdditionEta[account], issuerEpoch);
    }
    function confirmAddition(address account) external onlyIssuer {
        uint256 eta = pendingAdditionEta[account];
        if (eta == 0 || additionEpoch[account] != issuerEpoch) revert NothingPending();
        if (block.timestamp < eta) revert TimelockActive();
        delete pendingAdditionEta[account];
        approved[account] = true;
        emit ApprovalSet(account, true);
    }
    function remove(address account) external onlyIssuer {
        delete pendingAdditionEta[account];
        approved[account] = false;
        emit ApprovalSet(account, false);
    }
    function proposeIssuer(address next) external onlyIssuer {
        if (next == address(0) || next == address(this)) revert InvalidAddress();
        pendingIssuer = next;
        pendingIssuerEta = block.timestamp + TIMELOCK;
        emit IssuerProposed(next, pendingIssuerEta);
    }
    function cancelIssuer() external onlyIssuer { pendingIssuer = address(0); pendingIssuerEta = 0; }
    function acceptIssuer() external {
        if (msg.sender != pendingIssuer) revert Unauthorized();
        if (block.timestamp < pendingIssuerEta) revert TimelockActive();
        issuer = msg.sender;
        pendingIssuer = address(0);
        pendingIssuerEta = 0;
        ++issuerEpoch; // Pending additions from the former issuer cannot be confirmed.
        emit IssuerChanged(issuer, issuerEpoch);
    }
    function freeze(address account) external onlyIssuer { _setFreeze(account, true); }
    function unfreeze(address account) external onlyIssuer { _setFreeze(account, false); }
    function _setFreeze(address account, bool value) private {
        if (!freezeEnabled) revert FreezeDisabled();
        if (account == address(0) || account == address(this)) revert InvalidAddress();
        frozen[account] = value;
        emit FreezeSet(account, value);
    }

    function asset() external view returns (address) { return address(underlying); }
    function totalBacking() public view returns (uint256) { return underlying.balanceOf(address(this)); }
    // Surplus belongs exclusively to the configured treasury, not existing shares.
    function totalAssets() public view returns (uint256) { return Math.min(backingAvailable(), unfulfilledSupply()); }
    function backingRatio() external view returns (uint256) {
        return unfulfilledSupply() == 0 ? 10_000 : Math.mulDiv(backingAvailable(), 10_000, unfulfilledSupply());
    }
    function convertToAssets(uint256 shares) public view returns (uint256) {
        uint256 supply = unfulfilledSupply();
        return supply == 0 ? shares : Math.mulDiv(shares, totalAssets(), supply);
    }
    function convertToShares(uint256 assets) public view returns (uint256) {
        if (unfulfilledSupply() == 0) return assets;
        uint256 backing = totalAssets();
        return backing == 0 ? (assets == 0 ? 0 : type(uint256).max) : Math.mulDiv(assets, unfulfilledSupply(), backing);
    }
    function previewDeposit(uint256 assets) external view returns (uint256) { return convertToShares(assets); }
    function previewMint(uint256 shares) external view returns (uint256) {
        return unfulfilledSupply() == 0 ? shares : Math.mulDiv(shares, totalAssets(), unfulfilledSupply(), Math.Rounding.Ceil);
    }
    function previewRedeem(uint256 shares) public view returns (uint256) { if (redemptionMode == RedemptionMode.Async) revert AsyncPreview(); return convertToAssets(shares); }
    function previewWithdraw(uint256 assets) public view returns (uint256) {
        if (redemptionMode == RedemptionMode.Async) revert AsyncPreview();
        uint256 backing = totalAssets();
        if (unfulfilledSupply() == 0) return assets;
        return backing == 0 ? (assets == 0 ? 0 : type(uint256).max) : Math.mulDiv(assets, unfulfilledSupply(), backing, Math.Rounding.Ceil);
    }
    function available(address from, address to) external view returns (bool) {
        _controls(from, to);
        return true;
    }
    function maxDeposit(address receiver) public view returns (uint256) {
        if (!approved[msg.sender] || frozen[msg.sender] || frozen[receiver] || receiver == address(0)
            || receiver == address(this) || totalBacking() < claimableReserve + unfulfilledSupply()) return 0;
        try this.available(msg.sender, address(this)) returns (bool) {
            return type(uint256).max - Math.max(totalBacking(), totalSupply());
        } catch { return 0; }
    }
    function maxMint(address receiver) external view returns (uint256) { return maxDeposit(receiver); }
    function maxRedeem(address owner) public view returns (uint256) {
        if (frozen[owner]) return 0;
        if (redemptionMode == RedemptionMode.Async) return queues[owner].shares;
        try this.available(address(this), owner) returns (bool) { return balanceOf(owner); }
        catch { return 0; }
    }
    function maxWithdraw(address owner) external view returns (uint256) { return redemptionMode == RedemptionMode.Async ? (frozen[owner] ? 0 : queues[owner].assets) : convertToAssets(maxRedeem(owner)); }
    // Legacy T28 convenience selectors retained; standard ERC-4626 selectors below.
    function mint(address to, uint256 amount) external nonReentrant onlyApproved { _deposit(to, amount, msg.sender); }
    function deposit(uint256 assets, address receiver) external nonReentrant onlyApproved returns (uint256) {
        _deposit(receiver, assets, msg.sender); return assets;
    }
    function mint(uint256 shares, address receiver) external nonReentrant onlyApproved returns (uint256) {
        _deposit(receiver, shares, msg.sender); return shares;
    }
    function deposit(uint256 assets, address receiver, address controller) external nonReentrant returns (uint256) {
        _authorized(controller);
        if (!approved[controller]) revert Unauthorized();
        _deposit(receiver, assets, controller); return assets;
    }
    function mint(uint256 shares, address receiver, address controller) external nonReentrant returns (uint256) {
        _authorized(controller);
        if (!approved[controller]) revert Unauthorized();
        _deposit(receiver, shares, controller); return shares;
    }
    function _deposit(address to, uint256 amount, address payer) private {
        if (to == address(this) || to == address(0)) revert InvalidAddress();
        _controls(payer, address(this));
        _transferAllowed(payer, address(this), amount);
        _backed();
        uint256 beforeBalance = totalBacking();
        uint256 beforeSender = underlying.balanceOf(payer);
        underlying.safeTransferFrom(payer, address(this), amount);
        if (totalBacking() != beforeBalance + amount
            || underlying.balanceOf(payer) != beforeSender - amount) revert InexactTransfer();
        _mint(to, amount);
        _backed();
        emit Deposit(payer, to, amount, amount);
    }
    function redeem(address to, uint256 shares) external nonReentrant returns (uint256 assets) {
        if (redemptionMode == RedemptionMode.Async) return _claimRedeem(shares, to, msg.sender);
        assets = previewRedeem(shares); _withdraw(to, msg.sender, assets, shares);
    }
    function redeem(uint256 shares, address receiver, address owner) external nonReentrant returns (uint256 assets) {
        if (redemptionMode == RedemptionMode.Async) return _claimRedeem(shares, receiver, owner);
        assets = previewRedeem(shares); _withdraw(receiver, owner, assets, shares);
    }
    function withdraw(uint256 assets, address receiver, address owner) external nonReentrant returns (uint256 shares) {
        if (redemptionMode == RedemptionMode.Async) {
            RedeemQueue storage q = queues[owner];
            if (assets == 0 || assets > q.assets) revert InvalidAmount();
            shares = Math.mulDiv(assets, q.shares, q.assets, Math.Rounding.Ceil);
            _claim(receiver, owner, assets, shares);
            return shares;
        }
        if (assets > totalAssets()) revert BackingDeficit();
        shares = previewWithdraw(assets); _withdraw(receiver, owner, assets, shares);
    }
    function _withdraw(address to, address owner, uint256 assets, uint256 shares) private {
        if (to == address(this) || to == address(0)) revert InvalidAddress();
        // The wX holder need not be eligible to hold underlying. Check its actual sender/receiver only.
        _controls(address(this), to);
        _transferAllowed(address(this), to, assets);
        uint256 beforeBalance = totalBacking();
        if (beforeBalance < totalSupply()) emit BackingShortfall(beforeBalance, totalSupply());
        uint256 beforeRecipient = underlying.balanceOf(to);
        if (msg.sender != owner) _spendAllowance(owner, msg.sender, shares);
        _burn(owner, shares);
        underlying.safeTransfer(to, assets);
        if (totalBacking() != beforeBalance - assets
            || underlying.balanceOf(to) != beforeRecipient + assets) revert InexactTransfer();
        emit Withdraw(msg.sender, to, owner, assets, shares);
    }
    function checkBacking() external returns (bool healthy) {
        healthy = totalBacking() >= claimableReserve + unfulfilledSupply();
        if (!healthy) emit BackingShortfall(totalBacking(), totalSupply());
    }
    function recover() external nonReentrant returns (uint256 shares) {
        _nonRebasing();
        uint256 backing = totalBacking();
        uint256 liabilities = claimableReserve + unfulfilledSupply();
        shares = backing > liabilities ? backing - liabilities : 0;
        _mint(feeSink, shares);
        emit Recovered(feeSink, shares);
    }
    /// Pending shares remain loss-bearing liabilities until fulfilment; claimable shares have a fixed reserve.
    function unfulfilledSupply() public view returns (uint256) { return totalSupply() - totalClaimableShares; }
    function circulatingSupply() external view returns (uint256) { return unfulfilledSupply() - totalPendingShares; }
    function backingAvailable() public view returns (uint256) {
        uint256 backing = totalBacking();
        return backing > claimableReserve ? backing - claimableReserve : 0;
    }
    function share() external view returns (address) { return address(this); }
    function supportsInterface(bytes4 id) external view returns (bool) {
        return id == 0x01ffc9a7 || id == 0x2f0a18c5 ||
            (redemptionMode == RedemptionMode.Async && (id == 0xe3bc4e65 || id == 0x620ee8e4));
    }
    function setOperator(address operator, bool value) external returns (bool) {
        isOperator[msg.sender][operator] = value;
        emit OperatorSet(msg.sender, operator, value);
        return true;
    }
    function setRequestsPaused(bool value) external onlyIssuer {
        requestsPaused = value;
        emit RequestsPaused(value);
    }
    function pendingRedeemRequest(uint256 requestId, address controller) external view returns (uint256) {
        return requestId == 0 ? queues[controller].pending : 0;
    }
    function claimableRedeemRequest(uint256 requestId, address controller) external view returns (uint256) {
        return requestId == 0 ? queues[controller].shares : 0;
    }
    function claimableRedeemAssets(address controller) external view returns (uint256) { return queues[controller].assets; }
    function requestRedeem(uint256 shares, address controller, address owner) external nonReentrant returns (uint256) {
        if (redemptionMode != RedemptionMode.Async) revert AsyncOnly();
        if (requestsPaused) revert UnderlyingPaused();
        if (controller == address(0) || controller == address(this)) revert InvalidAddress();
        if (shares == 0) revert InvalidAmount();
        _controllerUnfrozen(controller);
        // Requesting locks wX, not underlying; owner need not be an eligible underlying holder.
        _controls(address(this), address(this));
        if (msg.sender != owner && !isOperator[owner][msg.sender]) _spendAllowance(owner, msg.sender, shares);
        _transfer(owner, address(this), shares);
        queues[controller].pending += shares;
        totalPendingShares += shares;
        emit RedeemRequest(controller, owner, 0, msg.sender, shares);
        return 0;
    }
    function cancelRedeem(uint256 shares, address controller) external nonReentrant {
        _authorized(controller);
        _controllerUnfrozen(controller);
        if (shares == 0 || shares > queues[controller].pending) revert InvalidAmount();
        queues[controller].pending -= shares;
        totalPendingShares -= shares;
        _transfer(address(this), controller, shares);
        emit RedeemCancelled(controller, shares);
    }
    /// Earmarks existing custody backing, never pulls a second deposit from the issuer.
    /// The earmark is always the live quote, so the issuer cannot choose a preferential exchange rate.
    /// `minAssets` is the issuer's floor: a donation only raises the quote and can no longer front-run
    /// the fulfil into reverting (self-audit RWAPAY-06); a fall below it still reverts.
    function fulfillRedeem(address controller, uint256 shares, uint256 minAssets) external nonReentrant onlyIssuer {
        if (redemptionMode != RedemptionMode.Async) revert AsyncOnly();
        RedeemQueue storage q = queues[controller];
        if (shares == 0 || shares > q.pending) revert InvalidAmount();
        if (totalBacking() < claimableReserve) revert BackingDeficit();
        uint256 assets = convertToAssets(shares);
        if (assets < minAssets) revert InvalidAmount();
        if (backingAvailable() < unfulfilledSupply()) emit BackingShortfall(backingAvailable(), unfulfilledSupply());
        q.pending -= shares; totalPendingShares -= shares;
        q.shares += shares; totalClaimableShares += shares;
        q.assets += assets; claimableReserve += assets;
        emit RedeemFulfilled(controller, shares, assets);
    }
    function _authorized(address controller) private view {
        if (msg.sender != controller && !isOperator[controller][msg.sender]) revert Unauthorized();
    }
    function _controllerUnfrozen(address controller) private view {
        if (frozen[controller]) revert WrapperFrozen(controller);
        if (freezeSelector != 0) _notFrozen(controller);
    }
    function _claimRedeem(uint256 shares, address receiver, address controller) private returns (uint256 assets) {
        RedeemQueue storage q = queues[controller];
        if (shares == 0 || shares > q.shares) revert InvalidAmount();
        assets = Math.mulDiv(shares, q.assets, q.shares);
        _claim(receiver, controller, assets, shares);
    }
    function _claim(address receiver, address controller, uint256 assets, uint256 shares) private {
        _authorized(controller);
        _controllerUnfrozen(controller);
        if (receiver == address(0) || receiver == address(this)) revert InvalidAddress();
        if (frozen[receiver]) revert WrapperFrozen(receiver);
        // Wrapper pause never gates fulfilled claims. Underlying transfer restrictions still apply.
        _nonRebasing(); _verified(address(this)); _verified(receiver);
        if (freezeSelector != 0) { _notFrozen(address(this)); _notFrozen(receiver); }
        _transferAllowed(address(this), receiver, assets);
        uint256 beforeBalance = totalBacking();
        // A seizure of reserved assets stops all claims until replenished, avoiding a race for reserves.
        if (beforeBalance < claimableReserve) revert BackingDeficit();
        uint256 beforeRecipient = underlying.balanceOf(receiver);
        RedeemQueue storage q = queues[controller];
        q.shares -= shares; q.assets -= assets;
        totalClaimableShares -= shares; claimableReserve -= assets;
        // withdraw rounds shares up. If it consumes the last share, unrepresentable asset dust
        // returns to unreserved backing rather than becoming an ownerless reserve.
        if (q.shares == 0 && q.assets != 0) { claimableReserve -= q.assets; q.assets = 0; }
        _burn(address(this), shares);
        underlying.safeTransfer(receiver, assets);
        if (totalBacking() != beforeBalance - assets || underlying.balanceOf(receiver) != beforeRecipient + assets) revert InexactTransfer();
        emit Withdraw(msg.sender, receiver, controller, assets, shares);
    }

    function _nonRebasing() private view {
        if (rebaseSelector != 0 && _read(rebaseSelector, abi.encodeWithSelector(rebaseSelector))) revert UnsupportedRebasing();
    }
    function _verified(address who) private view {
        if (verifiedSelector != 0 && !_read(verifiedSelector, abi.encodeWithSelector(verifiedSelector, who))) revert UnderlyingIneligible(who);
    }
    function _transferAllowed(address from, address to, uint256 amount) private view {
        if (transferSelector != 0 && !_read(transferSelector, abi.encodeWithSelector(transferSelector, from, to, amount))) revert UnderlyingTransferDenied();
    }
    function surplus() external view returns (uint256) {
        uint256 balance = underlying.balanceOf(address(this));
        uint256 liabilities = claimableReserve + unfulfilledSupply();
        return balance > liabilities ? balance - liabilities : 0;
    }
    function _backed() private view {
        if (totalBacking() < claimableReserve + unfulfilledSupply()) revert BackingDeficit();
    }
    function _read(bytes4 selector, bytes memory data) private view returns (bool) {
        (bool ok, bytes memory result) = address(underlying).staticcall(data);
        if (!ok || result.length != 32) revert ControlUnavailable(selector);
        uint256 value = abi.decode(result, (uint256));
        if (value > 1) revert ControlUnavailable(selector);
        return value == 1;
    }
    function _controls(address caller, address recipient) private view {
        _nonRebasing();
        _verified(address(this));
        _verified(recipient);
        if (pauseSelector != 0 && _read(pauseSelector, abi.encodeWithSelector(pauseSelector))) revert UnderlyingPaused();
        if (freezeSelector != 0) {
            _notFrozen(address(this));
            _notFrozen(caller);
            _notFrozen(recipient);
        }
    }
    function _notFrozen(address account) private view {
        if (_read(freezeSelector, abi.encodeWithSelector(freezeSelector, account))) revert UnderlyingFrozen(account);
    }
    function _update(address from, address to, uint256 amount) internal override {
        // Underlying pause/freeze never gates secondary trading; only explicit opt-in wX freeze does.
        if (frozen[from]) revert WrapperFrozen(from);
        if (frozen[to]) revert WrapperFrozen(to);
        super._update(from, to, amount);
    }
}
