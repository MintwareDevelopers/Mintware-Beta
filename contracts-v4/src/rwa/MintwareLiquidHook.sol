// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks}                from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager}          from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey}               from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta}          from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams}       from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Hooks}                 from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {TickMath}              from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary}          from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {LPFeeLibrary}          from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Currency}              from "@uniswap/v4-core/src/types/Currency.sol";

import {MWBoundedMarkRead} from "../lib/MWBoundedMarkRead.sol";
import {IMarketAssetMark} from "../vaults/IMarketAssetMark.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

/// @title MintwareLiquidHook
/// @notice One open pool with oracle-anchored dynamic fees and unrestricted liquidity removal.
/// @dev The owner initializes within the reference core band. Fees classify direction at entry;
/// unavailable marks fall back to the maximum fee unless configured to block. Configuration is
/// instant before initialization and timelocked for 48 hours afterward. Guardian pause gates swaps only.
contract MintwareLiquidHook is IHooks, Ownable2Step, IMarketAssetMark {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 public constant TIMELOCK = 48 hours;
    uint24 public constant MAX_SPEC_BAND = 7_000;
    uint24 public constant MAX_FEE_PIPS = 50_000;
    uint32 public constant MAX_MARK_AGE = 400 days;

    IPoolManager public immutable poolManager;
    IMarketAssetMark public immutable liquidMark;
    address public immutable override asset;
    address public immutable override quoteAsset;
    bool public immutable quoteIsCurrency0;
    uint8 private immutable assetDecimals;
    uint8 private immutable quoteDecimals;
    PoolId public poolId;
    PoolId public expectedPoolId;
    bool public poolBound;
    address public guardian;
    bool public tradingPaused;

    struct LiquidConfig {
        uint24 coreBandTicks;
        uint24 specBandTicks;
        uint24 towardFeePips;
        uint24 coreFeePips;
        uint24 specFeePips;
        uint24 maxFeePips;
        uint32 maxMarkAge;
        bool blockUnavailable;
        bool blockOutsideSpec;
        uint24 mevPipsPerGwei;
        uint24 mevCapPips;
    }
    LiquidConfig public liquidConfig;
    LiquidConfig public pendingLiquidConfig;
    uint64 public pendingLiquidConfigEta;
    error MarkUnavailable();
    event LiquidConfigProposed(LiquidConfig config, uint64 eta);
    event LiquidConfigApplied(LiquidConfig config);
    event LiquidMarkUnavailable(PoolId indexed poolId, uint24 feePips);

    event PoolBound(PoolId indexed poolId, int24 initTick);
    event GuardianSet(address indexed guardian);
    event TradingPaused(address indexed by);
    event TradingResumed(address indexed by);

    error RenounceDisabled();
    error OnlyPoolManager();
    error OnlyGuardian();
    error Unauthorized();
    error ZeroAddress();
    error BadConfig();
    error PoolAlreadyBound();
    error WrongPool();
    error NotDynamicFee();
    error InitOutsideCoreBand();
    error TradingIsPaused();
    error NothingPending();
    error TimelockActive();

    constructor(IPoolManager poolManager_, address owner_, address guardian_, IMarketAssetMark mark_)
        Ownable(owner_)
    {
        if (address(poolManager_) == address(0) || guardian_ == address(0)) revert ZeroAddress();
        poolManager = poolManager_;
        guardian = guardian_;
        liquidMark = mark_;
        asset = MWBoundedMarkRead.addressValue(address(mark_), IMarketAssetMark.asset.selector);
        quoteAsset = MWBoundedMarkRead.addressValue(address(mark_), IMarketAssetMark.quoteAsset.selector);
        if (asset == address(0) || quoteAsset == address(0) || asset == quoteAsset) revert BadConfig();
        assetDecimals = IERC20Metadata(asset).decimals();
        quoteDecimals = IERC20Metadata(quoteAsset).decimals();
        if (assetDecimals > 18 || quoteDecimals > 18) revert BadConfig();
        quoteIsCurrency0 = quoteAsset < asset;
        // Base admission requires the existing ratio adapter's sequencer safeguard.
        if (block.chainid == 8453 || block.chainid == 84532) {
            address sequencer = MWBoundedMarkRead.addressValue(address(mark_), bytes4(keccak256("sequencerUptimeFeed()")));
            if (sequencer.code.length == 0) revert BadConfig();
        }
        liquidConfig = LiquidConfig(500, 1500, 500, 3000, 10000, 50000, 90000, false, false, 0, 0);
        Hooks.validateHookPermissions(this, getHookPermissions());
        emit GuardianSet(guardian_);
    }

    function renounceOwnership() public pure override { revert RenounceDisabled(); }

    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: true,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: true,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        _;
    }

    function setGuardian(address guardian_) external onlyOwner {
        if (guardian_ == address(0)) revert ZeroAddress();
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    function pauseTrading() external {
        if (msg.sender != guardian && msg.sender != owner()) revert OnlyGuardian();
        tradingPaused = true;
        emit TradingPaused(msg.sender);
    }

    function resumeTrading() external onlyOwner {
        tradingPaused = false;
        emit TradingResumed(msg.sender);
    }

    function latestMark() external view override returns (uint256 priceWad, uint64 updatedAt) {
        return MWBoundedMarkRead.latestMark(liquidMark);
    }

    function isFresh() public view returns (bool) {
        (bool fresh,) = liquidReference();
        return fresh;
    }

    function oracleReady() external view returns (bool) {
        return isFresh();
    }

    function beforeInitialize(address sender, PoolKey calldata key, uint160 sqrtPriceX96)
        external override onlyPoolManager returns (bytes4)
    {
        if (poolBound) revert PoolAlreadyBound();
        if (sender != owner()) revert Unauthorized();
        if (address(key.hooks) != address(this) || key.tickSpacing <= 0
            || Currency.unwrap(key.currency0) != (quoteIsCurrency0 ? quoteAsset : asset)
            || Currency.unwrap(key.currency1) != (quoteIsCurrency0 ? asset : quoteAsset)) revert WrongPool();
        if (key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG) revert NotDynamicFee();
        (bool fresh, int24 referenceTick) = liquidReference();
        if (!fresh) revert MarkUnavailable();
        int24 liquidInitTick = TickMath.getTickAtSqrtPrice(sqrtPriceX96);
        if (_absDiff(liquidInitTick, referenceTick) > liquidConfig.coreBandTicks) revert InitOutsideCoreBand();
        poolId = key.toId();
        expectedPoolId = poolId;
        poolBound = true;
        emit PoolBound(poolId, liquidInitTick);
        return IHooks.beforeInitialize.selector;
    }

    function beforeAddLiquidity(address, PoolKey calldata key, ModifyLiquidityParams calldata, bytes calldata)
        external view override onlyPoolManager returns (bytes4)
    {
        _checkPool(key);
        return IHooks.beforeAddLiquidity.selector;
    }

    function beforeRemoveLiquidity(address, PoolKey calldata key, ModifyLiquidityParams calldata, bytes calldata)
        external view override onlyPoolManager returns (bytes4)
    {
        _checkPool(key);
        return IHooks.beforeRemoveLiquidity.selector;
    }

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external override onlyPoolManager returns (bytes4, BeforeSwapDelta, uint24)
    {
        _checkPool(key);
        if (tradingPaused) revert TradingIsPaused();
        (uint24 liquidFee, bool fresh, bool blocked) = liquidFeeState(params.zeroForOne);
        if (blocked) revert MarkUnavailable();
        if (!fresh) emit LiquidMarkUnavailable(poolId, liquidFee);
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, liquidFee | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta, bytes calldata)
        external view override onlyPoolManager returns (bytes4, int128)
    {
        _checkPool(key);
        return (IHooks.afterSwap.selector, 0);
    }

    /// @notice Independent mark mapped into PoolKey tick space, including decimals and orientation.
    /// Invalid, stale, future, reverting and unrepresentable marks share the fail-open fee fallback.
    function liquidReference() public view returns (bool fresh, int24 tick) {
        try this.liquidReferenceTick() returns (int24 t) { return (true, t); }
        catch { return (false, 0); }
    }

    function liquidReferenceTick() external view returns (int24) {
        (uint256 price, uint64 at) = MWBoundedMarkRead.latestMark(liquidMark);
        if (price == 0 || at == 0 || at > block.timestamp || block.timestamp - at > liquidConfig.maxMarkAge) revert MarkUnavailable();
        int24 lo = TickMath.MIN_TICK + 1;
        int24 hi = TickMath.MAX_TICK - 1;
        uint256 first = _liquidPriceWad(lo);
        uint256 last = _liquidPriceWad(hi);
        if (price < (quoteIsCurrency0 ? last : first) || price > (quoteIsCurrency0 ? first : last)) revert MarkUnavailable();
        // Floor in raw token1/token0 tick space. No squaring or decimal inversion overflow.
        while (lo < hi) {
            int24 mid = int24((int256(lo) + int256(hi) + 1) >> 1);
            uint256 value = _liquidPriceWad(mid);
            if (quoteIsCurrency0 ? value >= price : value <= price) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    function _liquidPriceWad(int24 tick) private view returns (uint256) {
        uint256 sqrt = TickMath.getSqrtPriceAtTick(tick);
        uint256 unit = 10 ** (18 + uint256(assetDecimals) - quoteDecimals);
        // Single full-precision quotient avoids intermediate rounding
        // when the asset has fewer decimals than the quote. For increasing prices use ceil:
        // ceil(value) <= integer mark is exact, whereas floor(value) <= mark admits a
        // whole extra WAD atom (a large tick error for tiny marks).
        if (sqrt <= type(uint128).max) {
            uint256 ratio192 = sqrt * sqrt;
            return quoteIsCurrency0 ? FullMath.mulDiv(1 << 192, unit, ratio192)
                : FullMath.mulDivRoundingUp(ratio192, unit, 1 << 192);
        }
        uint256 ratio = FullMath.mulDiv(sqrt, sqrt, 1 << 64);
        return quoteIsCurrency0 ? FullMath.mulDiv(1 << 128, unit, ratio)
            : FullMath.mulDivRoundingUp(ratio, unit, 1 << 128);
    }

    /// @notice Pre-swap quote; at the reference tick both directions pay the core fee.
    /// A toward trade is classified at entry, even if its size subsequently crosses the mark.
    function liquidFeeState(bool zeroForOne) public view returns (uint24 fee, bool fresh, bool blocked) {
        LiquidConfig memory c = liquidConfig;
        int24 referenceTick;
        (fresh, referenceTick) = liquidReference();
        if (!fresh) return (c.maxFeePips, false, c.blockUnavailable);
        (, int24 spot,,) = poolManager.getSlot0(poolId);
        uint256 distance = _absDiff(spot, referenceTick);
        bool toward = zeroForOne ? spot > referenceTick : spot < referenceTick;
        if (toward) fee = c.towardFeePips;
        else if (distance <= c.coreBandTicks) fee = c.coreFeePips;
        else if (distance <= c.specBandTicks) fee = c.coreFeePips + uint24(
            uint256(c.specFeePips - c.coreFeePips) * (distance - c.coreBandTicks) / (c.specBandTicks - c.coreBandTicks));
        else { fee = c.maxFeePips; blocked = c.blockOutsideSpec; }
        // Base's sequencer orders by priority fee. Disabled by default; no tax on other chains.
        if ((block.chainid == 8453 || block.chainid == 84532) && c.mevPipsPerGwei != 0) {
            uint256 tip = tx.gasprice > block.basefee ? tx.gasprice - block.basefee : 0;
            uint256 capTip = (uint256(c.mevCapPips) * 1 gwei + c.mevPipsPerGwei - 1) / c.mevPipsPerGwei;
            uint256 tax = tip >= capTip ? c.mevCapPips : tip * c.mevPipsPerGwei / 1 gwei;
            uint256 total = uint256(fee) + tax;
            fee = uint24(total > c.maxFeePips ? c.maxFeePips : total);
        }
    }

    function proposeLiquidConfig(LiquidConfig calldata c) external onlyOwner {
        if (c.coreBandTicks == 0 || c.coreBandTicks >= c.specBandTicks || c.specBandTicks > MAX_SPEC_BAND
            || c.towardFeePips > c.coreFeePips || c.coreFeePips > c.specFeePips || c.specFeePips > c.maxFeePips
            || c.maxFeePips > MAX_FEE_PIPS || c.maxMarkAge == 0 || c.maxMarkAge > MAX_MARK_AGE
            || c.mevCapPips > MAX_FEE_PIPS || c.mevPipsPerGwei > MAX_FEE_PIPS) revert BadConfig();
        if (!poolBound) { liquidConfig = c; emit LiquidConfigApplied(c); return; }
        pendingLiquidConfig = c;
        pendingLiquidConfigEta = uint64(block.timestamp + TIMELOCK);
        emit LiquidConfigProposed(c, pendingLiquidConfigEta);
    }

    function confirmLiquidConfig() external onlyOwner {
        if (pendingLiquidConfigEta == 0) revert NothingPending();
        if (block.timestamp < pendingLiquidConfigEta) revert TimelockActive();
        liquidConfig = pendingLiquidConfig;
        pendingLiquidConfigEta = 0;
        emit LiquidConfigApplied(liquidConfig);
    }

    // ── IHooks: unused (permission bits off; never called by the PoolManager) ─

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure override returns (bytes4) {
        return IHooks.afterInitialize.selector;
    }
    function afterAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata)
        external pure override returns (bytes4, BalanceDelta)
    {
        return (IHooks.afterAddLiquidity.selector, BalanceDelta.wrap(0));
    }
    function afterRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata)
        external pure override returns (bytes4, BalanceDelta)
    {
        return (IHooks.afterRemoveLiquidity.selector, BalanceDelta.wrap(0));
    }
    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure override returns (bytes4) {
        return IHooks.beforeDonate.selector;
    }
    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure override returns (bytes4) {
        return IHooks.afterDonate.selector;
    }

    function _checkPool(PoolKey calldata key) private view {
        if (!poolBound || PoolId.unwrap(key.toId()) != PoolId.unwrap(poolId)) revert WrongPool();
    }

    function _absDiff(int24 x, int24 y) private pure returns (uint256) {
        return x >= y ? uint256(int256(x) - int256(y)) : uint256(int256(y) - int256(x));
    }
}
