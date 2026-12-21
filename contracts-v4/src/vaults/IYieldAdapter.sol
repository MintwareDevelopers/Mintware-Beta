// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title  IYieldAdapter
/// @notice Single-asset custody and yield interface with best-effort withdrawals for engines and Earn vaults.
/// @dev ERC-4626 venues, including Aave static-aToken wrappers, use MintwareERC4626YieldAdapter.
interface IYieldAdapter {
    /// @notice Supply `amount` of the underlying (pulled from the caller) into the yield source.
    /// @dev    Caller (the vault) MUST `approve` first, and SHOULD check `maxSuppliable()` — a full
    ///         reserve makes the source's supply revert.
    function deposit(uint256 amount) external;

    /// @notice Best-effort withdraw of up to `amount` back to the caller. Returns the amount actually
    ///         returned (`<= amount`). NEVER reverts for a liquidity/availability reason — returns 0
    ///         or a partial amount so the caller can fall back to its own reserves.
    function withdraw(uint256 amount) external returns (uint256 withdrawn);

    /// @notice Deliver floor(holding * fWad / 1e18) units of each holding to `to` (fWad capped at 1e18).
    /// @dev Only the bound vault may call. Source failures return incomplete, never revert.
    ///      Redeem source shares where possible, otherwise transfer the remaining share entitlement
    ///      in kind. Caps apply only to redemption. `complete` reports delivery of every quantity;
    ///      callers must not burn a full claim on incomplete delivery. No valuation is required.
    function withdrawFraction(uint256 fWad, address to)
        external returns (uint256 assetsOut, uint256 sourceSharesOut, bool complete);

    /// @notice Underlying attributable to the caller in the source (principal + accrued yield).
    function totalAssets() external view returns (uint256);

    /// @notice How much can be withdrawn right now given source state (liquidity, paused/inactive).
    function maxWithdrawable() external view returns (uint256);

    /// @notice How much can be supplied right now (0 if the reserve is paused/frozen/inactive).
    function maxSuppliable() external view returns (uint256);
}
