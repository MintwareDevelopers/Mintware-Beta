// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20}          from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626}        from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20}       from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable}         from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step}    from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MWAdapterCall} from "../lib/MWAdapterCall.sol";
import {MWExactTransfer} from "../lib/MWExactTransfer.sol";

import {IYieldAdapter} from "./IYieldAdapter.sol";

/// @title  MintwareERC4626YieldAdapter
/// @notice Supplies one vault's assets to an ERC-4626 source with fee-net valuation and best-effort withdrawals.
/// @dev Supports Aave through its static-aToken ERC-4626 wrapper and ERC-4626 vaults such as Morpho.
///      The source's asset() must be the vault's underlying token, not the wrapper share token.
contract MintwareERC4626YieldAdapter is IYieldAdapter, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20   public immutable asset;       // underlying asset
    IERC4626 public immutable yieldSource;  // ERC-4626 yield source

    /// @notice The only address allowed to supply/withdraw. Owner-settable ONCE (deploy chicken-and-egg).
    address public vault;

    /// @notice Max underlying withdrawable per block (0 = unlimited). Bounds drain during toxic flow.
    uint256 public perBlockWithdrawCap;
    uint256 public pendingPerBlockWithdrawCap;
    uint256 public perBlockWithdrawCapEta;
    uint256 private _lastWithdrawBlock;
    uint256 private _withdrawnThisBlock;

    event VaultSet(address indexed vault);
    event PerBlockWithdrawCapSet(uint256 cap);
    event PerBlockWithdrawCapProposed(uint256 cap, uint256 eta);
    event PerBlockWithdrawCapCancelled();
    event Supplied(uint256 amount);
    event Withdrawn(uint256 requested, uint256 withdrawn);

    error OnlyVault();
    error ZeroAddress();
    error AssetMismatch();
    error VaultAlreadySet();
    error RenounceDisabled();
    error WithdrawCapNotReady();
    error NotSelf(); // round-4 audit fix: _withdrawCore is an internal-only self-call surface

    modifier onlyVault() {
        if (msg.sender != vault) revert OnlyVault();
        _;
    }

    /// @param asset_       The underlying token (USDC).
    /// @param yieldSource_ The ERC-4626 yield source — its `asset()` MUST equal `asset_`.
    /// @param vault_       Initial authorized vault (may be zero, set later via `setVault`).
    /// @param owner_       Adapter owner (roles + per-block cap).
    constructor(address asset_, address yieldSource_, address vault_, address owner_) Ownable(owner_) {
        if (asset_ == address(0) || yieldSource_ == address(0)) revert ZeroAddress();
        // Guard: the 4626 must actually be a vault over OUR asset (mis-wire / attacker source protection).
        if (IERC4626(yieldSource_).asset() != asset_) revert AssetMismatch();
        asset       = IERC20(asset_);
        yieldSource = IERC4626(yieldSource_);
        vault       = vault_; // zero allowed
    }

    // ── admin ──────────────────────────────────────────────────────────────────

    /// @notice Disabled — renouncing would freeze `perBlockWithdrawCap` at whatever it is (a cap of 1 would
    ///         leave exits extremely slow with no owner able to lift it). Ownership moves via the two-step
    ///         `transferOwnership` → `acceptOwnership` handoff instead (C-9a / F-06).
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function setVault(address vault_) external onlyOwner {
        if (vault_ == address(0)) revert ZeroAddress();
        if (vault != address(0)) revert VaultAlreadySet(); // one-time — the withdraw sink must be immutable
        vault = vault_;
        emit VaultSet(vault_);
    }

    /// @notice Lower exit throughput waits 48h. Raising it or removing the cap (0) is instant.
    /// Instant changes clear pending proposals. Every finite cap is positive and resets each block.
    function setPerBlockWithdrawCap(uint256 cap) external onlyOwner {
        if (cap != 0 && (perBlockWithdrawCap == 0 || cap < perBlockWithdrawCap)) {
            pendingPerBlockWithdrawCap = cap;
            perBlockWithdrawCapEta = block.timestamp + 48 hours;
            emit PerBlockWithdrawCapProposed(cap, perBlockWithdrawCapEta);
            return;
        }
        _cancelPerBlockWithdrawCap();
        perBlockWithdrawCap = cap;
        emit PerBlockWithdrawCapSet(cap);
    }

    function applyPerBlockWithdrawCap() external onlyOwner {
        if (perBlockWithdrawCapEta == 0 || block.timestamp < perBlockWithdrawCapEta) revert WithdrawCapNotReady();
        perBlockWithdrawCap = pendingPerBlockWithdrawCap;
        delete pendingPerBlockWithdrawCap;
        delete perBlockWithdrawCapEta;
        emit PerBlockWithdrawCapSet(perBlockWithdrawCap);
    }

    function cancelPerBlockWithdrawCap() external onlyOwner { _cancelPerBlockWithdrawCap(); }

    function _cancelPerBlockWithdrawCap() private {
        delete pendingPerBlockWithdrawCap;
        delete perBlockWithdrawCapEta;
        emit PerBlockWithdrawCapCancelled();
    }

    // ── IYieldAdapter ────────────────────────────────────────────────────────────

    /// @inheritdoc IYieldAdapter
    function deposit(uint256 amount) external override onlyVault nonReentrant {
        if (amount == 0) return;
        asset.safeTransferFrom(vault, address(this), amount);
        asset.forceApprove(address(yieldSource), amount);
        yieldSource.deposit(amount, address(this)); // 4626 shares minted to this adapter
        emit Supplied(amount);
    }

    /// @inheritdoc IYieldAdapter
    /// @dev Best-effort — `IYieldAdapter.withdraw()` is documented to NEVER revert for a liquidity/
    ///      availability reason. Round-4 audit fix: the whole read-then-redeem sequence used to have only
    ///      its LAST call (`redeem`) guarded — `previewWithdraw`/`balanceOf`/`maxRedeem` (and, transitively,
    ///      `maxWithdrawable()`'s own `previewRedeem`/`maxWithdraw` reads) were bare external calls that
    ///      could revert the whole `withdraw()` if the underlying 4626 gates its VIEW functions behind a
    ///      pause/emergency-shutdown switch (a common, realistic pattern for a Morpho-shaped vault — NOT
    ///      only the already-guarded `redeem` failure mode this file's own tests exercised). Isolated the
    ///      ENTIRE sequence behind one self-call boundary (`_withdrawCore`) instead of patching each call
    ///      individually, so ANY failure anywhere in it degrades to "serve 0 from buffer" uniformly.
    function withdraw(uint256 amount) external override onlyVault nonReentrant returns (uint256 withdrawn) {
        try this._withdrawCore(amount) returns (uint256 w) {
            withdrawn = w;
        } catch {
            return 0; // any failure in the read-then-redeem sequence → serve from the vault's own buffer instead
        }
    }

    /// @dev Redeems available shares within source and per-block limits through a catchable self-call.
    function _withdrawCore(uint256 amount) external returns (uint256 withdrawn) {
        if (msg.sender != address(this)) revert NotSelf();
        uint256 want = amount < maxWithdrawable() ? amount : maxWithdrawable();
        if (want == 0) return 0;
        uint256 shares  = yieldSource.previewWithdraw(want); // shares to net `want` (fee-grossed by source)
        uint256 bal     = yieldSource.balanceOf(address(this));
        if (shares > bal) shares = bal;                      // never ask for more shares than we hold
        uint256 srcMaxR = yieldSource.maxRedeem(address(this));
        if (shares > srcMaxR) shares = srcMaxR;              // respect source liquidity/pause ceiling
        if (shares == 0) return 0;
        withdrawn = yieldSource.redeem(shares, vault, address(this)); // actual USDC delivered, NET of any exit fee
        if (block.number != _lastWithdrawBlock) {
            _lastWithdrawBlock = block.number;
            _withdrawnThisBlock = 0;
        }
        _withdrawnThisBlock += withdrawn;
        emit Withdrawn(amount, withdrawn);
    }

    /// @inheritdoc IYieldAdapter
    /// @dev Each catchable operation is gas capped. Redemption is atomic: short delivery, excess
    /// share debit or cap violation rolls it back before transferring the original entitlement.
    function withdrawFraction(uint256 fWad, address to)
        external override onlyVault returns (uint256 assetsOut, uint256 sourceSharesOut, bool complete)
    {
        fWad = Math.min(fWad, 1e18);
        (bool cashOk, uint256 cash) = MWAdapterCall.read(
            address(asset), abi.encodeCall(IERC20.balanceOf, (address(this))), 30000);
        (bool sharesOk, uint256 held) = MWAdapterCall.read(
            address(yieldSource), abi.encodeCall(IERC20.balanceOf, (address(this))), 30000);
        complete = cashOk && sharesOk;
        uint256 cashDue = Math.mulDiv(cash, fWad, 1e18);
        uint256 sharesDue = Math.mulDiv(held, fWad, 1e18);
        if (cashDue != 0) {
            try this.fractionTransfer{gas: 120000}(asset, to, cashDue) { assetsOut = cashDue; }
            catch { complete = false; }
        }
        if (sharesDue == 0) return (assetsOut, 0, complete);
        try this.redeemFraction{gas: 350000}(sharesDue, to) returns (uint256 burned, uint256 received) {
            sharesDue -= burned;
            assetsOut += received;
        } catch {}
        if (sharesDue != 0) {
            try this.fractionTransfer{gas: 120000}(IERC20(address(yieldSource)), to, sharesDue) {
                sourceSharesOut = sharesDue;
            } catch { complete = false; }
        }
    }

    /// @dev Self-call rollback boundary; never exposed through the vault.
    function fractionTransfer(IERC20 token, address to, uint256 amount) external {
        if (msg.sender != address(this)) revert NotSelf();
        MWExactTransfer.safeTransferExact(token, to, amount);
    }

    function redeemFraction(uint256 shares, address to) external returns (uint256 burned, uint256 received) {
        if (msg.sender != address(this)) revert NotSelf();
        uint256 remaining = _blockRemaining();
        if (remaining == 0) return (0, 0);
        shares = Math.min(shares, yieldSource.maxRedeem(address(this)));
        if (perBlockWithdrawCap != 0) {
            // Without a value read a finite asset cap cannot safely size a redemption.
            uint256 capShares = yieldSource.convertToShares(remaining);
            shares = Math.min(shares, capShares);
        }
        if (shares == 0) return (0, 0);
        (bool previewOk, uint256 expected) = MWAdapterCall.read(
            address(yieldSource), abi.encodeCall(IERC4626.previewRedeem, (shares)), 50000);
        uint256 beforeShares = yieldSource.balanceOf(address(this));
        uint256 beforeAssets = asset.balanceOf(to);
        uint256 reported = yieldSource.redeem(shares, to, address(this));
        burned = beforeShares - yieldSource.balanceOf(address(this));
        received = asset.balanceOf(to) - beforeAssets;
        require(burned == shares && received != 0 && received == reported
            && received <= remaining && (!previewOk || received >= expected), "Fraction receipt");
        if (block.number != _lastWithdrawBlock) {
            _lastWithdrawBlock = block.number;
            _withdrawnThisBlock = 0;
        }
        _withdrawnThisBlock += received;
    }

    /// @inheritdoc IYieldAdapter
    /// @dev Strict, uncapped fee-net valuation. Keep exact ABI length validation so malformed
    /// source responses cannot become NAV; only the engine's exit decision bounds valuation gas.
    function totalAssets() external view override returns (uint256) {
        (bool ok, uint256 value) = MWAdapterCall.read(address(yieldSource),
            abi.encodeCall(IERC4626.previewRedeem, (yieldSource.balanceOf(address(this)))), gasleft());
        require(ok, "Source NAV unavailable");
        return value;
    }

    /// @inheritdoc IYieldAdapter
    /// @dev min(our fee-net redeemable assets, the source's `maxWithdraw`, per-block remaining). `mine` uses
    ///      `previewRedeem` (fee-net) so this never over-promises; `maxWithdraw` still gates on source
    ///      liquidity / pause (a frozen source returns 0 there).
    function maxWithdrawable() public view override returns (uint256) {
        uint256 mine   = yieldSource.previewRedeem(yieldSource.balanceOf(address(this)));
        uint256 srcMax = yieldSource.maxWithdraw(address(this));
        uint256 cap    = _blockRemaining();
        uint256 m = mine < srcMax ? mine : srcMax;
        return m < cap ? m : cap;
    }

    /// @inheritdoc IYieldAdapter
    /// @dev The 4626's own `maxDeposit` (0 if the source is capped/paused). Deposit is not a hot path.
    function maxSuppliable() external view override returns (uint256) {
        return yieldSource.maxDeposit(address(this));
    }

    function _blockRemaining() internal view returns (uint256) {
        if (perBlockWithdrawCap == 0) return type(uint256).max;
        if (block.number != _lastWithdrawBlock) return perBlockWithdrawCap;
        return perBlockWithdrawCap > _withdrawnThisBlock ? perBlockWithdrawCap - _withdrawnThisBlock : 0;
    }
}
