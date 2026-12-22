// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IYieldAdapter} from "./IYieldAdapter.sol";
import {IMarketAdapterBinding} from "./IMarketAdapterBinding.sol";
import {MWAdapterCall} from "../lib/MWAdapterCall.sol";
import {MWAdapterYieldStorage} from "../lib/MWAdapterYieldStorage.sol";

interface IRecoveryMarket {
    function adapter0() external view returns (IMarketAdapterBinding);
    function adapter1() external view returns (IMarketAdapterBinding);
    function token0() external view returns (IERC20);
    function token1() external view returns (IERC20);
    function feesOwed0() external view returns (uint256);
    function feesOwed1() external view returns (uint256);
    function positionLiquidity() external view returns (uint128);
    function removeLiquidityForExit(uint128 liquidity) external returns (uint256, uint256);
    function payExact(IERC20 token, address recipient, uint256 amount) external;
}

/// @dev Constructor-created by the lifecycle module; runtime hash verified before delegation.
/// Only the engine's internal lifecycle entry reaches this helper. It never burns shares itself.
contract MintwareMarketRecoveryModule {
    bytes32 private constant DIRECT_CALL_SLOT = keccak256("mintware.market.recovery.direct-call.v1");
    error DelegateCallOnly();
    constructor() {
        bytes32 slot = DIRECT_CALL_SLOT;
        assembly ("memory-safe") { sstore(slot, 1) }
    }
    modifier onlyDelegateCall() {
        bytes32 slot = DIRECT_CALL_SLOT;
        uint256 direct;
        assembly ("memory-safe") { direct := sload(slot) }
        if (direct != 0) revert DelegateCallOnly();
        _;
    }
    error InsufficientExitGas();

    /// @dev 1M allows a 500k cold multi-market valuation plus adapter/call overhead with margin.
    /// Allocate input first. 25k reserve exceeds 1M/63 (EIP-150) + 2,600 cold account cost
    /// + local call setup. Insufficient transaction gas must revert, never select recovery.
    function _adapterReadable(IMarketAdapterBinding adapter) private view returns (bool ok) {
        bytes memory input = abi.encodeCall(IYieldAdapter.totalAssets, ());
        if (gasleft() < 1_025_000) revert InsufficientExitGas();
        (ok,) = MWAdapterCall.read(address(adapter), input, 1_000_000);
    }
    event QuantityExit(address indexed recipient, uint256 fractionWad, uint256 sourceShares0, uint256 sourceShares1);
    error QuantityExitIncomplete();

    /// @dev Internal delegatecall only. Full quantity delivery is the precondition for a full burn.
    /// Unreadable valuation selects this path for both adapters so even a capped healthy leg can
    /// deliver its remaining source shares without requiring a value or retaining an unbacked claim.
    function quantityExit(uint256 shares, uint256 supply, address to)
        external onlyDelegateCall returns (bool recovery, uint256 out0, uint256 out1)
    {
        IRecoveryMarket e = IRecoveryMarket(address(this));
        IMarketAdapterBinding[2] memory adapters = [e.adapter0(), e.adapter1()];
        // One unavailable leg selects quantity delivery for both; no second probe is needed.
        if (_adapterReadable(adapters[0]) && _adapterReadable(adapters[1])) return (false, 0, 0);
        uint256 f = Math.mulDiv(shares, 1e18, supply);
        IERC20[2] memory tokens = [IERC20(e.token0()), IERC20(e.token1())];
        uint256[2] memory cash;
        uint256[2] memory sources;
        for (uint256 i; i < 2; ++i) {
            cash[i] = Math.mulDiv(tokens[i].balanceOf(address(this)) - (i == 0 ? e.feesOwed0() : e.feesOwed1()), f, 1e18);
        }
        uint128 liquidity = uint128(Math.mulDiv(e.positionLiquidity(), f, 1e18));
        IRecoveryMarket host = IRecoveryMarket(address(this));
        if (liquidity != 0) {
            (uint256 lp0, uint256 lp1) = host.removeLiquidityForExit(liquidity);
            cash[0] += lp0; cash[1] += lp1;
        }
        for (uint256 i; i < 2; ++i) {
            (uint256 assets, uint256 sourceShares) = _fraction(adapters[i], tokens[i], f, to);
            sources[i] = sourceShares;
            if (cash[i] != 0) host.payExact(tokens[i], to, cash[i]);
            cash[i] += assets;
        }
        emit QuantityExit(to, f, sources[0], sources[1]);
        return (true, cash[0], cash[1]);
    }

    function _fraction(IMarketAdapterBinding adapter, IERC20 token, uint256 f, address to)
        private returns (uint256 assets, uint256 sourceShares)
    {
        bool complete;
        // Trusted, vault-bound adapter; its source calls have their own smaller gas budgets.
        try adapter.withdrawFraction{gas: 800000}(f, to) returns (uint256 a, uint256 s, bool c) {
            assets = a; sourceShares = s; complete = c;
        } catch {}
        if (!complete) revert QuantityExitIncomplete();
        MWAdapterYieldStorage.Layout storage ys = MWAdapterYieldStorage.layout();
        // Retain the remaining holders' loss history. Unreadable gains cannot be charged a value fee.
        ys.highWaterMark[address(token)] = Math.mulDiv(ys.highWaterMark[address(token)], 1e18 - f, 1e18, Math.Rounding.Ceil);
    }

}
