// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20}          from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20}       from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable}         from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step}    from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MWAdapterCall} from "../lib/MWAdapterCall.sol";
import {MWExactTransfer} from "../lib/MWExactTransfer.sol";

import {IYieldAdapter} from "./IYieldAdapter.sol";

/// @title  MintwareIdleYieldAdapter
/// @notice Holds one vault's assets without investing them and caps net supplied principal.
/// @dev For lending through Aave static-aToken or other ERC-4626 vaults, use MintwareERC4626YieldAdapter.
contract MintwareIdleYieldAdapter is IYieldAdapter, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable asset; // the underlying this adapter holds (e.g. USDG)

    /// @notice The only address allowed to supply/withdraw. Owner-settable ONCE (deploy chicken-and-egg).
    address public vault;

    /// @notice Hard ceiling on cumulative principal the VAULT may ever supply (see `suppliedPrincipal` --
    ///         donations are NOT gated by this and do not count against it). Owner-adjustable; explicit
    ///         `type(uint256).max` removes the bound -- there is no implicit "unlimited" default.
    uint256 public depositCap;

    /// @notice Cumulative principal actually supplied by the vault (deposits minus withdrawals), tracked
    ///         separately from `asset.balanceOf(this)` so a plain donation can never move the deposit-cap gate
    ///         in EITHER direction: it can't bypass the cap (donations were never able to), and it can no
    ///         longer be used to GRIEF the cap closed either -- gating on raw balance let anyone freeze
    ///         deposits by donating up to `depositCap`. Donations still count fully toward `totalAssets()` /
    ///         `maxWithdrawable()`, i.e. toward depositor NAV; they simply stop mattering to the cap.
    uint256 public suppliedPrincipal;

    event VaultSet(address indexed vault);
    event DepositCapSet(uint256 cap);
    event Supplied(uint256 amount);
    event Withdrawn(uint256 requested, uint256 withdrawn);

    error OnlyVault();
    error ZeroAddress();
    error VaultAlreadySet();
    error RenounceDisabled();
    error DepositCapExceeded();

    modifier onlyVault() {
        if (msg.sender != vault) revert OnlyVault();
        _;
    }

    /// @param asset_       The underlying token (e.g. USDG).
    /// @param vault_       Initial authorized vault (may be zero, set later via `setVault`).
    /// @param owner_       Adapter owner (holds the deposit-cap lever).
    /// @param depositCap_  Starting cap in the underlying's own decimals. 0 = closed until raised.
    constructor(address asset_, address vault_, address owner_, uint256 depositCap_) Ownable(owner_) {
        if (asset_ == address(0)) revert ZeroAddress();
        asset = IERC20(asset_);
        vault = vault_; // zero allowed
        depositCap = depositCap_;
        emit DepositCapSet(depositCap_);
    }

    // ── admin ──────────────────────────────────────────────────────────────────

    /// @notice Disabled -- renouncing would freeze `depositCap` at whatever it is. Ownership moves via the
    ///         two-step `transferOwnership` → `acceptOwnership` handoff instead.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function setVault(address vault_) external onlyOwner {
        if (vault_ == address(0)) revert ZeroAddress();
        if (vault != address(0)) revert VaultAlreadySet(); // one-time -- the withdraw sink must be immutable
        vault = vault_;
        emit VaultSet(vault_);
    }

    /// @notice Raise or lower the bound on total assets this adapter will hold. Takes effect immediately --
    ///         lowering it below the current balance simply blocks further deposits, it never forces a
    ///         withdrawal (existing depositors are never touched by a cap change).
    function setDepositCap(uint256 cap) external onlyOwner {
        depositCap = cap;
        emit DepositCapSet(cap);
    }

    // ── IYieldAdapter ────────────────────────────────────────────────────────────

    /// @inheritdoc IYieldAdapter
    /// @dev Reverts `DepositCapExceeded` once `suppliedPrincipal + amount` would exceed `depositCap` -- checked
    ///      against TRACKED principal, not the live balance, so a plain donation to this contract can neither
    ///      bypass the cap (it never could) nor grief it closed for everyone else (it now cannot).
    function deposit(uint256 amount) external override onlyVault nonReentrant {
        if (amount == 0) return;
        if (suppliedPrincipal + amount > depositCap) revert DepositCapExceeded();
        asset.safeTransferFrom(vault, address(this), amount);
        suppliedPrincipal += amount;
        emit Supplied(amount);
    }

    /// @inheritdoc IYieldAdapter
    /// @dev Returns zero on a failed token transfer and reduces tracked principal only after delivery.
    function withdraw(uint256 amount) external override onlyVault nonReentrant returns (uint256 withdrawn) {
        uint256 bal = asset.balanceOf(address(this));
        withdrawn = amount < bal ? amount : bal;
        if (withdrawn == 0) return 0;
        (bool ok, bytes memory ret) = address(asset).call(abi.encodeCall(IERC20.transfer, (vault, withdrawn)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) return 0; // frozen/paused/non-compliant token
        suppliedPrincipal = withdrawn >= suppliedPrincipal ? 0 : suppliedPrincipal - withdrawn;
        emit Withdrawn(amount, withdrawn);
    }

    /// @inheritdoc IYieldAdapter
    function withdrawFraction(uint256 fWad, address to)
        external override onlyVault returns (uint256 assetsOut, uint256 sourceSharesOut, bool complete)
    {
        (bool ok, uint256 held) = MWAdapterCall.read(
            address(asset), abi.encodeCall(IERC20.balanceOf, (address(this))), 30000);
        if (!ok) return (0, 0, false);
        uint256 due = Math.mulDiv(held, Math.min(fWad, 1e18), 1e18);
        if (due == 0) return (0, 0, true);
        try this.fractionTransfer{gas: 120000}(to, due) {
            suppliedPrincipal = due >= suppliedPrincipal ? 0 : suppliedPrincipal - due;
            return (due, 0, true);
        } catch { return (0, 0, false); }
    }

    function fractionTransfer(address to, uint256 amount) external {
        require(msg.sender == address(this), "Not self");
        MWExactTransfer.safeTransferExact(asset, to, amount);
    }

    /// @inheritdoc IYieldAdapter
    function totalAssets() external view override returns (uint256) {
        return asset.balanceOf(address(this));
    }

    /// @inheritdoc IYieldAdapter
    /// @dev Always the full balance -- there is no source liquidity constraint to clamp against.
    function maxWithdrawable() external view override returns (uint256) {
        return asset.balanceOf(address(this));
    }

    /// @inheritdoc IYieldAdapter
    /// @dev Remaining room under `depositCap` against TRACKED principal (see `suppliedPrincipal`), so a caller
    ///      can check headroom the same way it would against a real ERC-4626 source's `maxDeposit` -- and a
    ///      donation-inflated balance never makes this read 0 when the cap actually has room.
    function maxSuppliable() external view override returns (uint256) {
        return suppliedPrincipal >= depositCap ? 0 : depositCap - suppliedPrincipal;
    }
}
