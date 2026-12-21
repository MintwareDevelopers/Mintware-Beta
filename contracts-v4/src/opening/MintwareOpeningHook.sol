// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {MWBoundedMarkRead} from "../lib/MWBoundedMarkRead.sol";
import {IMarketAssetMark} from "../vaults/IMarketAssetMark.sol";
import {MWV4PositionMath} from "../lib/MWV4PositionMath.sol";
import {MWMarketValuation} from "../lib/MWMarketValuation.sol";
import {MintwareMarketLifecycleModule} from "../vaults/MintwareMarketLifecycleModule.sol";

interface IOpeningState {
    function admin() external view returns (address);
    function opened() external view returns (bool);
    function engine() external view returns (address);
    function token() external view returns (address);
    function quote() external view returns (address);
    function poolKey() external view returns (PoolKey memory);
    function checkpointFees() external;
    function beforeLiquidityChange() external;
    function routeTradingFees(uint256 amount0, uint256 amount1) external returns (uint256, uint256);
}

interface IOpeningMarkEngine {
    function openingMarkConfig() external view returns (uint64, uint16, uint8, uint8);
    function lifecycleModule() external view returns (MintwareMarketLifecycleModule);
}

/// @title MintwareOpeningHook
/// @notice Only the opening creates the pool, only its engine supplies liquidity, and trading waits
///         for open. Liquidity callbacks route locked-period fees to the opening's separate ledger.
/// @dev Routes the engine's mark: pool spot until a one-way, 48-hour switch to an outside mark.
///      Pool spot is safe here only because
///      the opening engine mints shares solely through `MintwareMarketOpening`, which takes new money in the
///      pool's current mix under the payer's own limits. After switching, the core's conservative
///      mark/spot entry valuation and freshness/band checks still apply.
contract MintwareOpeningHook is IHooks, IMarketAssetMark {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    IPoolManager public immutable poolManager;
    IOpeningState public immutable opening;

    uint64 public constant EXTERNAL_MARK_DELAY = 48 hours;
    IMarketAssetMark public externalMark;
    IMarketAssetMark public pendingExternalMark;
    uint64 public externalMarkValidAfter;

    event ExternalMarkProposed(address indexed mark, uint64 validAfter);
    event ExternalMarkCancelled(address indexed mark);
    event ExternalMarkApplied(address indexed mark);

    error NotAdmin();
    error ExternalMarkAlreadySet();
    error InvalidExternalMark();
    error NoPendingExternalMark();
    error ExternalMarkTooEarly();
    error InvalidMarkDecimals();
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
            afterAddLiquidity: true,
            beforeRemoveLiquidity: true,
            afterRemoveLiquidity: true,
            beforeSwap: true,
            afterSwap: false,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: true,
            afterRemoveLiquidityReturnDelta: true
        });
    }

    // ── pool access and fee checkpoints ───────────────────────────────────────────────────────

    function beforeInitialize(address sender, PoolKey calldata, uint160) external view onlyPoolManager returns (bytes4) {
        if (sender != address(opening)) revert NotOpening();
        return IHooks.beforeInitialize.selector;
    }

    function beforeAddLiquidity(address sender, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external onlyPoolManager returns (bytes4)
    {
        if (sender != opening.engine() || sender == address(0)) revert NotEngine();
        opening.beforeLiquidityChange();
        return IHooks.beforeAddLiquidity.selector;
    }

    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external onlyPoolManager returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (!opening.opened()) revert NotOpen();
        opening.checkpointFees();
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    // ── one-way mark routing ──────────────────────────────────────────────────

    modifier onlyAdmin() {
        if (msg.sender != opening.admin()) revert NotAdmin();
        _;
    }

    /// @notice Schedule the sole spot-to-outside switch. Replacing a proposal restarts the full delay.
    function proposeExternalMark(IMarketAssetMark candidate) external onlyAdmin {
        if (!opening.opened()) revert NotOpen();
        if (address(externalMark) != address(0)) revert ExternalMarkAlreadySet();
        _checkExternalMark(candidate);
        pendingExternalMark = candidate;
        externalMarkValidAfter = uint64(block.timestamp) + EXTERNAL_MARK_DELAY;
        emit ExternalMarkProposed(address(candidate), externalMarkValidAfter);
    }

    function cancelExternalMark() external onlyAdmin {
        address candidate = address(pendingExternalMark);
        if (candidate == address(0)) revert NoPendingExternalMark();
        delete pendingExternalMark;
        delete externalMarkValidAfter;
        emit ExternalMarkCancelled(candidate);
    }

    /// @notice Validate the live source against the engine's exact entry rules before switching forever.
    function applyExternalMark() external onlyAdmin {
        IMarketAssetMark candidate = pendingExternalMark;
        if (address(candidate) == address(0)) revert NoPendingExternalMark();
        if (block.timestamp < externalMarkValidAfter) revert ExternalMarkTooEarly();
        _checkExternalMark(candidate);
        IOpeningMarkEngine engine = IOpeningMarkEngine(opening.engine());
        (uint64 maxAge, uint16 maxDeviationBps, uint8 assetDecimals, uint8 quoteDecimals) =
            engine.openingMarkConfig();
        // Compare live token metadata with the engine's immutable valuation units.
        if (assetDecimals > 18 || quoteDecimals > 18
            || IERC20Metadata(opening.token()).decimals() != assetDecimals
            || IERC20Metadata(opening.quote()).decimals() != quoteDecimals) revert InvalidMarkDecimals();
        (uint256 price, uint64 at) = MWBoundedMarkRead.latestMark(candidate);
        if (price == 0) revert MWMarketValuation.ZeroMark();
        if (at == 0) revert MWMarketValuation.MissingMarkTimestamp();
        if (at > block.timestamp) revert MWMarketValuation.FutureMark();
        if (block.timestamp - at > maxAge) revert MWMarketValuation.StaleMark();
        PoolKey memory key = opening.poolKey();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
        // Reuse the engine guard, including raw-quote rounding and the mark-relative denominator.
        engine.lifecycleModule().assertPoolSpotNearMark(
            price, sqrtPriceX96, Currency.unwrap(key.currency0) == opening.quote(),
            assetDecimals, quoteDecimals, maxDeviationBps
        );
        externalMark = candidate;
        delete pendingExternalMark;
        delete externalMarkValidAfter;
        emit ExternalMarkApplied(address(candidate));
    }

    function _checkExternalMark(IMarketAssetMark candidate) private view {
        if (address(candidate) == address(this) || address(candidate).code.length == 0
            || MWBoundedMarkRead.addressValue(address(candidate), IMarketAssetMark.asset.selector) != opening.token() || MWBoundedMarkRead.addressValue(address(candidate), IMarketAssetMark.quoteAsset.selector) != opening.quote()) {
            revert InvalidExternalMark();
        }
    }

    function asset() external view returns (address) { return opening.token(); }

    function quoteAsset() external view returns (address) { return opening.quote(); }

    /// @return priceWad Quote whole tokens per whole asset token, scaled by 1e18.
    /// @return updatedAt Outside source observation time after the switch; current time for pool spot.
    function latestMark() external view returns (uint256 priceWad, uint64 updatedAt) {
        IMarketAssetMark source = externalMark;
        if (address(source) != address(0)) return MWBoundedMarkRead.latestMark(source);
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

    function afterAddLiquidity(address, PoolKey calldata key, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta fees, bytes calldata)
        external onlyPoolManager returns (bytes4, BalanceDelta)
    {
        return (IHooks.afterAddLiquidity.selector, _routeFees(key, fees));
    }

    function beforeRemoveLiquidity(address sender, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external onlyPoolManager returns (bytes4)
    {
        if (sender != opening.engine()) revert NotEngine();
        opening.beforeLiquidityChange();
        return IHooks.beforeRemoveLiquidity.selector;
    }

    function afterRemoveLiquidity(address, PoolKey calldata key, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta fees, bytes calldata)
        external onlyPoolManager returns (bytes4, BalanceDelta)
    {
        return (IHooks.afterRemoveLiquidity.selector, _routeFees(key, fees));
    }

    function _routeFees(PoolKey calldata key, BalanceDelta fees) private returns (BalanceDelta) {
        (uint256 cut0, uint256 cut1) = opening.routeTradingFees(
            uint256(uint128(fees.amount0())), uint256(uint128(fees.amount1()))
        );
        // Mint claims instead of transferring tokens: neither frozen token can block the other exit leg.
        if (cut0 != 0) poolManager.mint(address(opening), key.currency0.toId(), cut0);
        if (cut1 != 0) poolManager.mint(address(opening), key.currency1.toId(), cut1);
        return toBalanceDelta(int128(uint128(cut0)), int128(uint128(cut1)));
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
