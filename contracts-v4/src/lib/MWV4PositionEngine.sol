// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MWV4Settlement} from "./MWV4Settlement.sol";

/// @notice Shared direct-PoolManager position operation for Mintware's typed position owners.
/// @dev Executes one modifyLiquidity call and settles its delta in the caller's context. Position
///      identity, range, hook data, NAV, token measurement, and claim accounting remain caller-owned.
///      This function does not open or close an unlock; callers must already be inside their own
///      PoolManager unlock callback.
library MWV4PositionEngine {
    /// @notice Apply one V4 position mutation and return its raw delta to the typed position owner.
    /// @dev The caller settles the returned delta within its active PoolManager unlock.
    function modify(
        IPoolManager poolManager,
        PoolKey memory key,
        ModifyLiquidityParams memory params,
        bytes memory hookData
    ) internal returns (BalanceDelta delta) {
        (delta,) = poolManager.modifyLiquidity(key, params, hookData);
    }

    /// @notice Measured settlement in PoolKey order, including verified virtual currencies.
    function modifyAssets(
        IPoolManager manager, PoolKey memory key, ModifyLiquidityParams memory params,
        IERC20 asset0, IERC20 asset1
    ) internal returns (uint256 amount0, uint256 amount1) {
        uint256 before0 = asset0.balanceOf(address(this));
        uint256 before1 = asset1.balanceOf(address(this));
        BalanceDelta delta = modify(manager, key, params, bytes(""));
        MWV4Settlement.settleAssetDelta(manager, key, delta, asset0, asset1);
        uint256 after0 = asset0.balanceOf(address(this));
        uint256 after1 = asset1.balanceOf(address(this));
        return params.liquidityDelta > 0 ? (before0 - after0, before1 - after1)
            : (after0 - before0, after1 - before1);
    }
}
