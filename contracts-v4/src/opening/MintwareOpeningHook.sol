// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IMarketAssetMark} from "../vaults/IMarketAssetMark.sol";
import {MWV4PositionMath} from "../lib/MWV4PositionMath.sol";

interface IOpeningState {
    function opened() external view returns (bool);
    function engine() external view returns (address);
    function token() external view returns (address);
    function quote() external view returns (address);
    function poolKey() external view returns (PoolKey memory);
}

/// @title MintwareOpeningHook
/// @notice The hook on a market-opening pool. Three rules and nothing else:
///         only the opening may create the pool (so nobody can create it first at another price),
///         only the market engine may add liquidity, and nobody may trade until the opening has opened.
/// @dev Also serves as the engine's non-quote mark by reporting pool spot. That is safe here only because
///      the opening engine mints shares solely through `MintwareMarketOpening`, which takes new money in the
///      pool's current mix (a share count that does not depend on price) under the payer's own limits.
contract MintwareOpeningHook is IHooks, IMarketAssetMark {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    IPoolManager public immutable poolManager;
    IOpeningState public immutable opening;

    error NotPoolManager();
    error NotOpening();
    error NotEngine();
    error NotOpen();
    error HookNotImplemented();

    constructor(IPoolManager poolManager_, address opening_) {
        poolManager = poolManager_;
        opening = IOpeningState(opening_);
        Hooks.validateHookPermissions(this, getHookPermissions());
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: true,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: false,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    // ── the three rules ───────────────────────────────────────────────────────

    function beforeInitialize(address sender, PoolKey calldata, uint160) external view onlyPoolManager returns (bytes4) {
        if (sender != address(opening)) revert NotOpening();
        return IHooks.beforeInitialize.selector;
    }

    function beforeAddLiquidity(address sender, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external view onlyPoolManager returns (bytes4)
    {
        if (sender != opening.engine() || sender == address(0)) revert NotEngine();
        return IHooks.beforeAddLiquidity.selector;
    }

    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external view onlyPoolManager returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (!opening.opened()) revert NotOpen();
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    // ── the engine's mark: pool spot ──────────────────────────────────────────

    function asset() external view returns (address) { return opening.token(); }

    function quoteAsset() external view returns (address) { return opening.quote(); }

    /// @return priceWad Quote whole tokens per whole asset token, scaled by 1e18, at current pool spot.
    function latestMark() external view returns (uint256 priceWad, uint64 updatedAt) {
        PoolKey memory key = opening.poolKey();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
        address token = opening.token();
        bool quoteIs0 = Currency.unwrap(key.currency0) != token;
        uint8 assetDecimals = IERC20Metadata(token).decimals();
        uint8 quoteDecimals = IERC20Metadata(opening.quote()).decimals();
        // Value of one whole asset token scaled by 1e18, in quote raw units, then to quote whole units.
        uint256 raw = MWV4PositionMath.quoteValue(10 ** assetDecimals * 1e18, sqrtPriceX96, quoteIs0);
        priceWad = Math.mulDiv(raw, 1, 10 ** quoteDecimals);
        updatedAt = uint64(block.timestamp);
    }

    // ── unused callbacks ──────────────────────────────────────────────────────

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata)
        external pure returns (bytes4, BalanceDelta)
    {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external pure returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata)
        external pure returns (bytes4, BalanceDelta)
    {
        revert HookNotImplemented();
    }

    function afterSwap(address, PoolKey calldata, SwapParams calldata, BalanceDelta, bytes calldata)
        external pure returns (bytes4, int128)
    {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }
}
