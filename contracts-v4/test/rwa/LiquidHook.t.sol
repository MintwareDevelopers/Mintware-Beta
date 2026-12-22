// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketEngine} from "../../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {Test} from "forge-std/Test.sol";
import {MintwareLiquidHook as Hook} from "../../src/rwa/MintwareLiquidHook.sol";
import {IMarketAssetMark} from "../../src/vaults/IMarketAssetMark.sol";
import {ChainlinkUsdRatioMarketMark} from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";
import {OwnedIssuerToken} from "./OwnedPoolFixtures.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {LiquidHookDeployment} from "./LiquidHookDeployment.sol";

contract LiquidSlotManager {
    int24 public tick;
    function setTick(int24 t) external { tick = t; }
    function extsload(bytes32) external view returns (bytes32) {
        return bytes32(uint256(TickMath.getSqrtPriceAtTick(tick)) | (uint256(uint24(tick)) << 160));
    }
}
contract LiquidMarkFixture is IMarketAssetMark {
    address public override asset;
    address public override quoteAsset;
    uint256 public price = 1e18;
    uint64 public at;
    bool public fail;
    constructor(address a, address q) { asset = a; quoteAsset = q; at = uint64(block.timestamp); }
    function set(uint256 p, uint64 t, bool f) external { price = p; at = t; fail = f; }
    function latestMark() external view returns (uint256, uint64) { require(!fail, "unavailable"); return (price, at); }
}
contract LiquidFeedFixture {
    uint8 public decimals = 8;
    int256 public answer = 1e8;
    uint256 public at;
    uint256 public started;
    constructor() { at = block.timestamp; started = block.timestamp - 2 hours; }
    function set(int256 a) external { answer = a; }
    function latestRoundData() external view returns(uint80,int256,uint256,uint256,uint80) {
        return (1, answer, started, at, 1);
    }
}
contract LiquidHookTest is Test {
    Hook hook;
    LiquidSlotManager manager;
    LiquidMarkFixture mark;
    PoolKey key;
    address asset = address(0x1000);
    address quote = address(0x2000);
    event LiquidMarkUnavailable(PoolId indexed poolId, uint24 feePips);
    function setUp() public {
        vm.warp(10 days); vm.chainId(31337);
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(uint8(18), false), asset);
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(uint8(18), false), quote);
        manager = new LiquidSlotManager();
        mark = new LiquidMarkFixture(asset, quote);
        hook = _deploy(IMarketAssetMark(address(mark)));
        key = PoolKey(Currency.wrap(asset), Currency.wrap(quote), 0x800000, 60, IHooks(address(hook)));
        vm.prank(address(manager)); hook.beforeInitialize(address(this), key, uint160(1 << 96));
    }
    function _deploy(IMarketAssetMark m) internal returns (Hook h) {
        bytes memory args = abi.encode(manager,address(this),address(this),m);
        bytes memory code = vm.getCode("MintwareLiquidHook.sol:MintwareLiquidHook");
        address deployed = LiquidHookDeployment.deploy(code,args);
        h = Hook(deployed);
    }
    function _config() internal pure returns(Hook.LiquidConfig memory) {
        return Hook.LiquidConfig(500,1500,500,3000,10000,50000,90000,false,false,0,0);
    }
    function _apply(Hook.LiquidConfig memory c) internal {
        hook.proposeLiquidConfig(c); vm.warp(block.timestamp + 48 hours); hook.confirmLiquidConfig();
        mark.set(1e18,uint64(block.timestamp),false);
    }
    function _fee(bool direction) internal returns(uint24) {
        vm.prank(address(manager));
        (,,uint24 f) = hook.beforeSwap(address(0xBAD),key,SwapParams(direction,-1,0),"");
        return f & 0x3fffff;
    }
    function test_oversized_mark_uses_existing_unavailable_fee_policy() public {
        bytes memory payload = new bytes(65_536);
        vm.mockCall(address(mark), abi.encodeCall(mark.latestMark, ()), payload);
        assertFalse(hook.isFresh{gas: 300_000}());
        vm.expectRevert(Hook.MarkUnavailable.selector);
        hook.latestMark{gas: 300_000}();
        assertEq(_fee(true), 50000);
        vm.clearMockedCalls();
        vm.mockCallRevert(address(mark), abi.encodeCall(mark.latestMark, ()), payload);
        assertFalse(hook.oracleReady{gas: 300_000}());
        assertEq(_fee(false), 50000);
        vm.clearMockedCalls();
        Hook.LiquidConfig memory c = _config();
        c.blockUnavailable = true;
        _apply(c);
        vm.mockCall(address(mark), abi.encodeCall(mark.latestMark, ()), payload);
        vm.expectRevert(Hook.MarkUnavailable.selector);
        _fee(true);
        vm.prank(address(manager));
        assertEq(hook.beforeRemoveLiquidity(address(this), key, ModifyLiquidityParams(0, 60, -1, bytes32(0)), ""),
            IHooks.beforeRemoveLiquidity.selector);
    }

    function test_direction_and_edges() public {
        assertEq(_fee(true),3000); assertEq(_fee(false),3000);
        int24[6] memory ticks = [int24(1),500,501,1000,1500,1501];
        uint24[6] memory fees = [uint24(3000),3000,3007,6500,10000,50000];
        for(uint256 i;i<ticks.length;++i) {
            manager.setTick(ticks[i]); assertEq(_fee(true),500); assertEq(_fee(false),fees[i]);
            manager.setTick(-ticks[i]); assertEq(_fee(false),500); assertEq(_fee(true),fees[i]);
        }
    }
    function test_stale_event_and_optional_block() public {
        vm.warp(block.timestamp + 90001);
        vm.expectEmit(true,false,false,true,address(hook)); emit LiquidMarkUnavailable(hook.poolId(),50000);
        assertEq(_fee(true),50000);
        Hook.LiquidConfig memory c = _config(); c.blockUnavailable = true; _apply(c);
        mark.set(0,uint64(block.timestamp),false);
        vm.expectRevert(Hook.MarkUnavailable.selector); _fee(false);
    }
    function test_invalid_marks_fall_back() public {
        uint256 now_ = block.timestamp;
        mark.set(1e18,0,false); assertEq(_fee(true),50000);
        mark.set(1e18,uint64(now_+1),false); assertEq(_fee(false),50000);
        mark.set(0,uint64(now_),false); assertEq(_fee(true),50000);
        mark.set(type(uint256).max,uint64(now_),false); assertEq(_fee(true),50000);
        mark.set(1e18,uint64(now_),true); assertEq(_fee(false),50000);
        mark.set(1e18,uint64(now_),false); vm.warp(now_+90000); assertEq(_fee(true),3000);
    }
    function test_sequencer_down_and_grace() public {
        LiquidFeedFixture a = new LiquidFeedFixture(); LiquidFeedFixture q = new LiquidFeedFixture();
        LiquidFeedFixture seq = new LiquidFeedFixture(); seq.set(0);
        ChainlinkUsdRatioMarketMark ratio = new ChainlinkUsdRatioMarketMark(asset,quote,address(a),address(q),address(seq),3600);
        vm.chainId(84532);
        hook = _deploy(ratio); key.hooks = IHooks(address(hook));
        vm.prank(address(manager)); hook.beforeInitialize(address(this),key,uint160(1<<96));
        seq.set(1); assertEq(_fee(true),50000);
        seq.set(0); assertEq(_fee(true),3000);
        vm.warp(block.timestamp-1 hours); assertEq(_fee(false),50000);
    }
    function test_mev_default_cap_and_chain_scope() public {
        vm.chainId(8453); vm.fee(1 gwei); vm.txGasPrice(101 gwei); assertEq(_fee(true),3000);
        Hook.LiquidConfig memory c = _config(); c.mevPipsPerGwei=1000; c.mevCapPips=4000; _apply(c);
        vm.fee(1 gwei); vm.txGasPrice(3 gwei); assertEq(_fee(true),5000);
        vm.txGasPrice(type(uint64).max); assertEq(_fee(true),7000);
        vm.chainId(84532); assertEq(_fee(true),7000);
        vm.chainId(1); assertEq(_fee(true),3000);
        vm.chainId(8453); vm.txGasPrice(0); assertEq(_fee(true),3000);
        manager.setTick(1501); vm.txGasPrice(100 gwei); assertEq(_fee(false),50000);
    }
    function test_timelock_and_outside_block_only_away() public {
        Hook.LiquidConfig memory c=_config(); c.blockOutsideSpec=true;
        hook.proposeLiquidConfig(c); vm.expectRevert(Hook.TimelockActive.selector); hook.confirmLiquidConfig();
        vm.warp(block.timestamp+48 hours); hook.confirmLiquidConfig(); mark.set(1e18,uint64(block.timestamp),false);
        manager.setTick(1501); assertEq(_fee(true),500); vm.expectRevert(Hook.MarkUnavailable.selector); _fee(false);
        vm.expectRevert(Hook.NothingPending.selector); hook.confirmLiquidConfig();
    }
    function test_liquidity_open() public {
        vm.startPrank(address(manager));
        assertEq(hook.beforeAddLiquidity(address(999),key,ModifyLiquidityParams(0,60,1,0),""),IHooks.beforeAddLiquidity.selector);
        assertEq(hook.beforeRemoveLiquidity(address(999),key,ModifyLiquidityParams(0,60,-1,0),""),IHooks.beforeRemoveLiquidity.selector);
        (bytes4 result,) = hook.afterSwap(address(999),key,SwapParams(true,-1,0),BalanceDelta.wrap(0),"");
        assertEq(result,IHooks.afterSwap.selector); vm.stopPrank();
    }
    function testFuzz_fee_bounded_and_toward_no_more_expensive(int24 raw, uint256 tip, uint24 rate, uint24 cap) public {
        Hook.LiquidConfig memory c=_config(); c.mevPipsPerGwei=uint24(bound(rate,0,50000)); c.mevCapPips=uint24(bound(cap,0,50000)); _apply(c);
        int24 t=int24(bound(int256(raw),-887271,887271)); manager.setTick(t);
        vm.chainId(8453); vm.txGasPrice(uint64(tip)); vm.fee(0);
        uint24 a=_fee(true); uint24 b=_fee(false);
        assertLe(a,hook.MAX_FEE_PIPS()); assertLe(b,hook.MAX_FEE_PIPS());
        if(t>0) assertLe(a,b); else if(t<0) assertLe(b,a);
    }
    function test_decimal_orders_and_mark_directions() public {
        for (uint256 i; i < 4; ++i) {
            address a = i % 2 == 0 ? address(0x3000) : address(0x4000);
            address q = i % 2 == 0 ? address(0x4000) : address(0x3000);
            uint8 ad = i < 2 ? 18 : 6;
            uint8 qd = i < 2 ? 6 : 18;
            deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(ad, false), a);
            deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(qd, false), q);
            LiquidMarkFixture m = new LiquidMarkFixture(a,q);
            m.set(4000e18,uint64(block.timestamp),false);
            Hook h = _deploy(m);
            (bool fresh,int24 referenceTick) = h.liquidReference(); assertTrue(fresh);
            // Independent expected raw-price tick for 4000 quote/asset with a 12-decimal gap.
            if (ad == 18) assertApproxEqAbs(int256(referenceTick), a < q ? int256(-193380) : int256(193379), 2);
            else assertApproxEqAbs(int256(referenceTick), a < q ? int256(359269) : int256(-359270), 2);
            PoolKey memory k = PoolKey(Currency.wrap(a<q?a:q),Currency.wrap(a<q?q:a),0x800000,60,IHooks(address(h)));
            vm.prank(address(manager));h.beforeInitialize(address(this),k,TickMath.getSqrtPriceAtTick(referenceTick));
            manager.setTick(referenceTick+1000);
            (uint24 toward,,)=h.liquidFeeState(true);(uint24 away,,)=h.liquidFeeState(false);
            assertEq(toward,500);assertEq(away,6500);
            m.set(8000e18,uint64(block.timestamp),false);
            (,int24 next)=h.liquidReference();
            if(q<a) assertLt(next,referenceTick); else assertGt(next,referenceTick);
        }
    }
    function test_config_validation_authority_and_pause() public {
        Hook.LiquidConfig memory c=_config();c.coreBandTicks=c.specBandTicks;
        vm.expectRevert(Hook.BadConfig.selector);hook.proposeLiquidConfig(c);
        c=_config();c.towardFeePips=c.coreFeePips+1;
        vm.expectRevert(Hook.BadConfig.selector);hook.proposeLiquidConfig(c);
        c=_config();c.maxFeePips=50001;
        vm.expectRevert(Hook.BadConfig.selector);hook.proposeLiquidConfig(c);
        c=_config();c.maxMarkAge=0;
        vm.expectRevert(Hook.BadConfig.selector);hook.proposeLiquidConfig(c);
        vm.prank(address(123));vm.expectRevert();hook.proposeLiquidConfig(_config());
        hook.pauseTrading();vm.expectRevert(Hook.TradingIsPaused.selector);_fee(true);
        hook.resumeTrading();assertEq(_fee(true),3000);
        vm.expectRevert(Hook.OnlyPoolManager.selector);hook.beforeSwap(address(this),key,SwapParams(true,-1,0),"");
    }
    function test_engine_pairing_rejects_wrong_mark_and_pool() public {
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager=address(manager);c.poolKey=key;c.quoteAsset=quote;c.nonQuoteMark=address(mark);
        c.lifecycleModule=deployCode("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule");
        c.policy=address(new MintwareMarketPolicy(address(this)));c.initialOwner=address(this);
        c.tickLower=-600;c.tickUpper=600;c.maxMarkAge=90000;
        c.principalCap=10000e18;c.minInitialContribution=1e18;c.maxSpotMarkDeviationBps=300;c.maxPositionBps=8000;
        c.recenterEdgeTicks=60;c.maxRecenterTickMove=600;c.recenterCooldown=3600;
        MintwareMarketEngine e=new MintwareMarketEngine(c);
        assertEq(address(e.nonQuoteMark()),address(mark));
        c.nonQuoteMark=address(new LiquidMarkFixture(asset,quote));
        vm.expectRevert(MintwareMarketEngineCore.InvalidConfiguration.selector);new MintwareMarketEngine(c);
        c.nonQuoteMark=address(mark);c.poolKey.tickSpacing=30;
        vm.expectRevert(MintwareMarketEngineCore.InvalidConfiguration.selector);new MintwareMarketEngine(c);
    }
    function test_prelaunch_config_and_owner_pool_binding() public {
        Hook h=_deploy(mark);Hook.LiquidConfig memory c=_config();c.towardFeePips=100;
        h.proposeLiquidConfig(c);assertEq(h.pendingLiquidConfigEta(),0);
        PoolKey memory k=key;k.hooks=IHooks(address(h));
        vm.prank(address(manager));vm.expectRevert(Hook.Unauthorized.selector);h.beforeInitialize(address(99),k,uint160(1<<96));
        k.fee=3000;
        vm.prank(address(manager));vm.expectRevert(Hook.NotDynamicFee.selector);h.beforeInitialize(address(this),k,uint160(1<<96));
        k.fee=0x800000;
        vm.prank(address(manager));h.beforeInitialize(address(this),k,uint160(1<<96));
        vm.prank(address(manager));vm.expectRevert(Hook.PoolAlreadyBound.selector);h.beforeInitialize(address(this),k,uint160(1<<96));
        k.tickSpacing=30;
        vm.prank(address(manager));vm.expectRevert(Hook.WrongPool.selector);h.beforeSwap(address(99),k,SwapParams(true,-1,0),"");
    }
    function test_small_mark_does_not_add_a_whole_price_atom() public {
        mark.set(1,uint64(block.timestamp),false);
        (bool fresh,int24 t)=hook.liquidReference();assertTrue(fresh);
        // floor(log(1e-18)/log(1.0001)); floor-price comparison incorrectly admits almost 2e-18.
        assertEq(int256(t),-414487);
        LiquidMarkFixture inverse=new LiquidMarkFixture(quote,asset);
        inverse.set(1,uint64(block.timestamp),false);
        Hook h=_deploy(inverse);
        (fresh,t)=h.liquidReference();assertTrue(fresh);assertEq(int256(t),414486);
    }
    function test_timelock_replacement_boundary_and_owner_handoff() public {
        Hook.LiquidConfig memory c = _config();
        c.towardFeePips = 100;
        uint256 start = vm.getBlockTimestamp();
        hook.proposeLiquidConfig(c);
        assertEq(hook.pendingLiquidConfigEta(), start + 48 hours);
        manager.setTick(1);
        assertEq(_fee(true), 500);

        vm.warp(start + 24 hours);
        c.towardFeePips = 200;
        hook.proposeLiquidConfig(c);
        assertEq(hook.pendingLiquidConfigEta(), start + 72 hours);
        vm.warp(start + 48 hours);
        vm.expectRevert(Hook.TimelockActive.selector);
        hook.confirmLiquidConfig();

        address nextOwner = address(0xB0B);
        hook.transferOwnership(nextOwner);
        assertEq(hook.owner(), address(this));
        vm.prank(nextOwner);
        hook.acceptOwnership();
        assertEq(hook.owner(), nextOwner);
        vm.warp(start + 72 hours - 1);
        vm.prank(nextOwner);
        vm.expectRevert(Hook.TimelockActive.selector);
        hook.confirmLiquidConfig();
        vm.warp(start + 72 hours);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", address(this)));
        hook.confirmLiquidConfig();
        vm.prank(nextOwner);
        hook.confirmLiquidConfig();
        mark.set(1e18, uint64(block.timestamp), false);
        assertEq(_fee(true), 200);
        assertEq(hook.pendingLiquidConfigEta(), 0);
        vm.prank(nextOwner);
        vm.expectRevert(Hook.RenounceDisabled.selector);
        hook.renounceOwnership();
    }

    function test_guardian_pause_and_unavailable_mark_never_gate_liquidity() public {
        address guardian = address(0x600D);
        hook.setGuardian(guardian);
        Hook.LiquidConfig memory c = _config();
        c.blockUnavailable = true;
        _apply(c);
        mark.set(0, 0, true);
        vm.prank(address(0xBAD));
        vm.expectRevert(Hook.OnlyGuardian.selector);
        hook.pauseTrading();
        vm.prank(guardian);
        hook.pauseTrading();
        vm.expectRevert(Hook.TradingIsPaused.selector);
        _fee(true);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", guardian));
        hook.resumeTrading();
        vm.startPrank(address(manager));
        assertEq(hook.beforeAddLiquidity(address(999), key, ModifyLiquidityParams(0, 60, 1, 0), ""), IHooks.beforeAddLiquidity.selector);
        assertEq(hook.beforeRemoveLiquidity(address(999), key, ModifyLiquidityParams(0, 60, -1, 0), ""), IHooks.beforeRemoveLiquidity.selector);
        // Zero delta is the fee-collection path.
        assertEq(hook.beforeRemoveLiquidity(address(999), key, ModifyLiquidityParams(0, 60, 0, 0), ""), IHooks.beforeRemoveLiquidity.selector);
        vm.stopPrank();
        hook.resumeTrading();
        vm.expectRevert(Hook.MarkUnavailable.selector);
        _fee(true);
    }

    function test_initialize_requires_fresh_mark_within_core() public {
        Hook h = _deploy(mark);
        PoolKey memory k = key;
        k.hooks = IHooks(address(h));
        mark.set(0, 0, true);
        vm.prank(address(manager));
        vm.expectRevert(Hook.MarkUnavailable.selector);
        h.beforeInitialize(address(this), k, uint160(1 << 96));
        mark.set(1e18, uint64(block.timestamp), false);
        vm.startPrank(address(manager));
        vm.expectRevert(Hook.InitOutsideCoreBand.selector);
        h.beforeInitialize(address(this), k, TickMath.getSqrtPriceAtTick(-501));
        vm.expectRevert(Hook.InitOutsideCoreBand.selector);
        h.beforeInitialize(address(this), k, TickMath.getSqrtPriceAtTick(501));
        h.beforeInitialize(address(this), k, TickMath.getSqrtPriceAtTick(500));
        vm.stopPrank();
        assertTrue(h.poolBound());
    }

    function testFuzz_fee_interpolation_matches_config(
        uint24 coreBand, uint24 specBand, uint24 toward, uint24 coreFee,
        uint24 specFee, uint24 maxFee, int24 rawTick
    ) public {
        Hook.LiquidConfig memory c = _config();
        c.coreBandTicks = uint24(bound(coreBand, 1, 6999));
        c.specBandTicks = uint24(bound(specBand, c.coreBandTicks + 1, 7000));
        c.maxFeePips = uint24(bound(maxFee, 0, 50000));
        c.specFeePips = uint24(bound(specFee, 0, c.maxFeePips));
        c.coreFeePips = uint24(bound(coreFee, 0, c.specFeePips));
        c.towardFeePips = uint24(bound(toward, 0, c.coreFeePips));
        _apply(c);
        int24 tick = int24(bound(int256(rawTick), -8000, 8000));
        manager.setTick(tick);
        uint256 distance = uint256(tick < 0 ? -int256(tick) : int256(tick));
        uint256 expected = c.coreFeePips;
        if (distance > c.specBandTicks) expected = c.maxFeePips;
        else if (distance > c.coreBandTicks) {
            expected += uint256(c.specFeePips - c.coreFeePips)
                * (distance - c.coreBandTicks) / (c.specBandTicks - c.coreBandTicks);
        }
        assertEq(_fee(tick < 0), expected);
        assertEq(_fee(tick > 0), tick == 0 ? c.coreFeePips : c.towardFeePips);
    }

    function test_hook_size() public view { assertLe(address(hook).code.length,24576); }
}
