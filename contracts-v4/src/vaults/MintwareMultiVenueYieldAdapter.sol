// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IYieldAdapter} from "./IYieldAdapter.sol";
import {IMarketAdapterBinding} from "./IMarketAdapterBinding.sol";

/// @notice Bounded child-adapter routing in the engine/Earn adapter slot. No engine storage changes.
/// @dev Port of the archived principal-clamped router. Exact-transfer underlying required.
/// Caps gate NEW lending; yield, losses, exits and governance tightening can leave existing exposure
/// above a cap. Such exposure cannot receive more funds. Withdrawals may consume the whole buffer.
contract MintwareMultiVenueYieldAdapter is IMarketAdapterBinding, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;
    uint256 private constant BPS = 10_000;
    uint256 public constant TRUST_DELAY = 48 hours;
    uint256 public constant MAX_VENUES = 8;
    uint256 private constant CHILD_GAS = 500_000;
    IERC20 public immutable asset;
    address public vault;
    address public keeper;
    uint16 public maxVenueWeightBps = 5000;
    uint16 public maxYieldBps = 2000;
    uint16 public maxLentBps = 9000;
    uint16 public minBufferBps = 1000;
    uint256 public minBufferAssets;
    struct Venue { IYieldAdapter adapter; uint16 weightBps; }
    Venue[] private _venues;
    mapping(address => bool) public trustedVenue;
    mapping(address => uint256) public trustEta;
    mapping(address => uint256) public deployedPrincipal;
    // Zero means no lending, including before the owner sets a cap.
    mapping(address => uint256) public venueCap;

    error OnlyVault(); error OnlyCurator(); error NotSelf(); error ZeroAddress();
    error VaultAlreadySet(); error InvalidCap(); error WeightOverflow(); error EmptyVenues();
    error VenueWeightCapExceeded(); error VenueNotTrusted(); error TrustPending();
    error InvalidBinding(); error DuplicateVenue(); error FundedVenue(); error ReceiptMismatch();
    error NavUnavailable(address venue); error RenounceDisabled();
    event VaultSet(address indexed vault);
    event KeeperSet(address indexed keeper);
    event VenueTrustProposed(address indexed venue, uint256 eta);
    event VenueTrustSet(address indexed venue, bool trusted);
    event MaxVenueWeightSet(uint16 maxWeightBps);
    event MaxYieldBpsSet(uint16 maxYieldBps);
    event LimitsSet(uint16 lentBps, uint16 bufferBps, uint256 bufferAssets);
    event VenueCapSet(address indexed venue, uint256 cap);
    event VenuesSet(uint256 count, uint16 totalWeightBps);
    event CuratorAction(bytes32 indexed reasonCode, bytes32 indexed decisionHash);
    event Rebalanced(uint256 pulled, uint256 redeployed);
    event Supplied(uint256 amount, uint256 deployed);
    event Withdrawn(uint256 requested, uint256 withdrawn);
    event VenueUnavailable(address indexed venue);

    modifier onlyVault() { if (msg.sender != vault) revert OnlyVault(); _; }
    modifier onlyCurator() { if (msg.sender != owner() && msg.sender != keeper) revert OnlyCurator(); _; }
    constructor(address asset_, address vault_, address owner_) Ownable(owner_) {
        if (asset_.code.length == 0 || vault_ == address(0)) revert ZeroAddress();
        asset = IERC20(asset_); vault = vault_;
    }
    function renounceOwnership() public view override onlyOwner { revert RenounceDisabled(); }
    function setVault(address v) external onlyOwner {
        if (v == address(0)) revert ZeroAddress();
        if (vault != address(0)) revert VaultAlreadySet();
        vault = v; emit VaultSet(v);
    }
    function setKeeper(address k) external onlyOwner { keeper = k; emit KeeperSet(k); }
    function setMaxVenueWeightBps(uint16 cap) external onlyOwner {
        if (cap == 0 || cap > BPS) revert InvalidCap();
        maxVenueWeightBps = cap; emit MaxVenueWeightSet(cap);
    }
    function setMaxYieldBps(uint16 bps) external onlyOwner {
        if (bps > BPS) revert InvalidCap();
        maxYieldBps = bps; emit MaxYieldBpsSet(bps);
    }
    function setLimits(uint16 lent, uint16 buffer, uint256 absoluteBuffer) external onlyOwner {
        if (lent > BPS || buffer > BPS || uint256(lent) + buffer > BPS) revert InvalidCap();
        maxLentBps = lent; minBufferBps = buffer; minBufferAssets = absoluteBuffer;
        emit LimitsSet(lent, buffer, absoluteBuffer);
    }
    function setVenueCap(address a, uint256 cap) external onlyOwner {
        venueCap[a] = cap; emit VenueCapSet(a, cap);
    }
    /// @notice First true call proposes; a second true call after 48h confirms. False cancels instantly.
    function setVenueTrust(address a, bool trust) external onlyOwner {
        if (!trust) {
            delete trustEta[a]; trustedVenue[a] = false; emit VenueTrustSet(a, false); return;
        }
        _binding(a);
        if (trustedVenue[a]) return;
        if (trustEta[a] == 0) {
            trustEta[a] = block.timestamp + TRUST_DELAY;
            emit VenueTrustProposed(a, trustEta[a]); return;
        }
        if (block.timestamp < trustEta[a]) revert TrustPending();
        delete trustEta[a]; trustedVenue[a] = true; emit VenueTrustSet(a, true);
    }
    function _binding(address a) private view {
        if (a == address(this) || a.code.length == 0) revert InvalidBinding();
        if (address(IMarketAdapterBinding(a).asset()) != address(asset)
            || IMarketAdapterBinding(a).vault() != address(this)) revert InvalidBinding();
    }
    function setVenues(IYieldAdapter[] calldata adapters, uint16[] calldata weights,
        bytes32 reason, bytes32 decision) external onlyCurator nonReentrant {
        _setVenues(adapters, weights); emit CuratorAction(reason, decision);
    }
    function _setVenues(IYieldAdapter[] calldata adapters, uint16[] calldata weights) private {
        if (adapters.length == 0 || adapters.length > MAX_VENUES || adapters.length != weights.length)
            revert EmptyVenues();
        // Never forget a funded/frozen child. Retain it at weight zero until fully drained.
        for (uint256 i; i < _venues.length; ++i) {
            address old = address(_venues[i].adapter);
            bool retained;
            for (uint256 j; j < adapters.length; ++j) if (address(adapters[j]) == old) retained = true;
            if (!retained) {
                (bool ok, uint256 nav) = _read(old, IYieldAdapter.totalAssets.selector);
                if (!ok || nav != 0 || deployedPrincipal[old] != 0) revert FundedVenue();
            }
        }
        uint256 total;
        delete _venues;
        for (uint256 i; i < adapters.length; ++i) {
            address a = address(adapters[i]);
            if (!trustedVenue[a] && (weights[i] != 0 || deployedPrincipal[a] == 0)) revert VenueNotTrusted();
            _binding(a);
            if (weights[i] > maxVenueWeightBps) revert VenueWeightCapExceeded();
            for (uint256 j; j < i; ++j) if (adapters[j] == adapters[i]) revert DuplicateVenue();
            total += weights[i]; _venues.push(Venue(adapters[i], weights[i]));
        }
        if (total > maxLentBps || total + minBufferBps > BPS) revert WeightOverflow();
        emit VenuesSet(adapters.length, uint16(total));
    }
    function venuesLength() external view returns (uint256) { return _venues.length; }
    function venueAt(uint256 i) external view returns (address, uint16) {
        return (address(_venues[i].adapter), _venues[i].weightBps);
    }
    /// @notice Atomic policy-target update plus best-effort rebalance, one decision commitment.
    function rebalance(IYieldAdapter[] calldata adapters, uint16[] calldata weights,
        bytes32 reason, bytes32 decision) external onlyCurator nonReentrant {
        _setVenues(adapters, weights);
        uint256 pulled;
        for (uint256 i; i < _venues.length; ++i) pulled += _pull(address(_venues[i].adapter), type(uint256).max);
        uint256 deployed = _deploy();
        emit Rebalanced(pulled, deployed); emit CuratorAction(reason, decision);
    }
    function deposit(uint256 amount) external onlyVault nonReentrant {
        uint256 before = asset.balanceOf(address(this));
        asset.safeTransferFrom(vault, address(this), amount);
        if (asset.balanceOf(address(this)) - before != amount) revert ReceiptMismatch();
        emit Supplied(amount, _deploy());
    }
    function _deploy() private returns (uint256 deployed) {
        uint256 nav = totalAssets();
        uint256 reserve = Math.max(minBufferAssets, Math.mulDiv(nav, minBufferBps, BPS, Math.Rounding.Ceil));
        uint256 lent;
        for (uint256 i; i < _venues.length; ++i) lent += exposure(address(_venues[i].adapter));
        uint256 limit = Math.mulDiv(nav, maxLentBps, BPS);
        for (uint256 i; i < _venues.length; ++i) {
            Venue memory v = _venues[i]; address a = address(v.adapter);
            if (!trustedVenue[a]) continue;
            uint256 target = Math.min(venueCap[a], Math.mulDiv(nav, Math.min(v.weightBps, maxVenueWeightBps), BPS));
            uint256 held = exposure(a);
            uint256 cash = asset.balanceOf(address(this));
            uint256 want = Math.min(target > held ? target - held : 0, cash > reserve ? cash - reserve : 0);
            want = Math.min(want, limit > lent ? limit - lent : 0);
            (bool ok, uint256 room) = _read(a, IYieldAdapter.maxSuppliable.selector);
            if (!ok) { emit VenueUnavailable(a); continue; }
            want = Math.min(want, room);
            if (want == 0) continue;
            try this.moveChild{gas: CHILD_GAS}(a, want, true) returns (uint256 got) {
                deployedPrincipal[a] += got; deployed += got; lent += got;
            } catch { emit VenueUnavailable(a); }
        }
    }
    function withdraw(uint256 amount) external onlyVault nonReentrant returns (uint256 withdrawn) {
        for (uint256 i; i < _venues.length && asset.balanceOf(address(this)) < amount; ++i)
            _pull(address(_venues[i].adapter), amount - asset.balanceOf(address(this)));
        withdrawn = Math.min(amount, asset.balanceOf(address(this)));
        if (withdrawn != 0) asset.safeTransfer(vault, withdrawn);
        emit Withdrawn(amount, withdrawn);
    }
    /// @dev Out of audit scope: explicitly incomplete, revert-free fallback. No funds move and
    /// the caller must preserve the claim. MultiVenue is not approved for recovery-mode engines.
    function withdrawFraction(uint256, address) external onlyVault returns (uint256, uint256, bool) {
        return (0, 0, false);
    }
    function _pull(address a, uint256 amount) private returns (uint256 got) {
        (bool ok, uint256 room) = _read(a, IYieldAdapter.maxWithdrawable.selector);
        if (!ok) { emit VenueUnavailable(a); return 0; }
        uint256 want = Math.min(amount, room);
        if (want == 0) return 0;
        try this.moveChild{gas: CHILD_GAS}(a, want, false) returns (uint256 actual) {
            got = actual;
            uint256 p = deployedPrincipal[a]; deployedPrincipal[a] = actual >= p ? 0 : p - actual;
        } catch { emit VenueUnavailable(a); }
    }
    /// @dev Self-call rolls back a failed child AND its allowance. Never trust child return values.
    function moveChild(address a, uint256 amount, bool supply) external returns (uint256 actual) {
        if (msg.sender != address(this)) revert NotSelf();
        uint256 before = asset.balanceOf(address(this));
        if (supply) {
            asset.forceApprove(a, amount); IYieldAdapter(a).deposit(amount); asset.forceApprove(a, 0);
            actual = before - asset.balanceOf(address(this));
            if (actual != amount) revert ReceiptMismatch();
        } else {
            IYieldAdapter(a).withdraw(amount);
            actual = asset.balanceOf(address(this)) - before;
        }
    }
    function ceiling(address a) public view returns (uint256) {
        uint256 p = deployedPrincipal[a]; return _satAdd(p, Math.mulDiv(p, maxYieldBps, BPS));
    }
    function exposure(address a) public view returns (uint256) {
        return Math.max(deployedPrincipal[a], childAssets(a));
    }
    function childAssets(address a) public view returns (uint256) {
        (bool ok, uint256 nav) = _read(a, IYieldAdapter.totalAssets.selector);
        // An unreadable NAV is not a zero-valued position: fail closed to avoid share mispricing.
        if (!ok) revert NavUnavailable(a);
        return Math.min(nav, ceiling(a));
    }
    function totalAssets() public view returns (uint256 total) {
        total = asset.balanceOf(address(this));
        for (uint256 i; i < _venues.length; ++i) total = _satAdd(total, childAssets(address(_venues[i].adapter)));
    }
    function maxWithdrawable() external view returns (uint256 total) {
        total = asset.balanceOf(address(this));
        for (uint256 i; i < _venues.length; ++i) {
            address a = address(_venues[i].adapter);
            (bool ok, uint256 room) = _read(a, IYieldAdapter.maxWithdrawable.selector);
            if (ok) total = _satAdd(total, Math.min(room, ceiling(a)));
        }
    }
    /// @dev The buffer itself can accept deposits even when every child is full.
    function maxSuppliable() external pure returns (uint256) { return type(uint256).max; }
    /// @dev Fixed gas and fixed-size return copy prevent gas/returndata grief from one child.
    function _read(address a, bytes4 selector) private view returns (bool ok, uint256 value) {
        bytes memory data = abi.encodeWithSelector(selector);
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            ok := staticcall(50000, a, add(data, 32), 4, ptr, 32)
            ok := and(ok, eq(returndatasize(), 32))
            value := mload(ptr)
        }
    }
    function _satAdd(uint256 a, uint256 b) private pure returns (uint256) {
        unchecked { return b > type(uint256).max - a ? type(uint256).max : a + b; }
    }
}
