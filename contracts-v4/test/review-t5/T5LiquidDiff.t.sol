// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MintwareMarketEngine} from "../../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareRwaAppraisalHook as ApprHook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {MintwareLiquidHook as NewHook} from "../../src/rwa/MintwareLiquidHook.sol";
import {MWBoundedMarkRead} from "../../src/lib/MWBoundedMarkRead.sol";
import {OldRwaAppraisalHook as OldHook} from "./OldRwaAppraisalHook.sol";
import {IMarketAssetMark} from "../../src/vaults/IMarketAssetMark.sol";
import {LiquidSlotManager, LiquidMarkFixture} from "../rwa/LiquidHook.t.sol";
import {LiquidHookDeployment} from "../rwa/LiquidHookDeployment.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";

/// Differential test: pre-T5 hook in Mode.Liquid vs the new MintwareLiquidHook, same mark/manager/inputs.
/// T7b intentionally replaces provider revert payloads with MarkUnavailable; other behavior stays equivalent.
contract T5LiquidDiff is Test {
    LiquidSlotManager manager;
    LiquidMarkFixture mark;
    NewHook n;
    OldHook o;
    PoolKey kn;
    PoolKey ko;
    address asset = address(0x1000);
    address quote = address(0x2000);

    function setUp() public {
        vm.warp(10 days); vm.chainId(31337);
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(uint8(18), false), asset);
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(uint8(18), false), quote);
        manager = new LiquidSlotManager();
        mark = new LiquidMarkFixture(asset, quote);
        n = NewHook(LiquidHookDeployment.deploy(
            vm.getCode("MintwareLiquidHook.sol:MintwareLiquidHook"),
            abi.encode(manager, address(this), address(this), IMarketAssetMark(address(mark)))));
        OldHook.Config memory cfg = OldHook.Config(500, 1500, 1000, 3600, 7 days, 3000, 10000, 2000, 7 days);
        o = OldHook(LiquidHookDeployment.deploy(
            vm.getCode("OldRwaAppraisalHook.sol:OldRwaAppraisalHook"),
            abi.encode(manager, address(this), address(this), address(this), cfg, uint8(1), IMarketAssetMark(address(mark)))));
        assertEq(uint8(o.mode()), 1);
        kn = PoolKey(Currency.wrap(asset), Currency.wrap(quote), 0x800000, 60, IHooks(address(n)));
        ko = PoolKey(Currency.wrap(asset), Currency.wrap(quote), 0x800000, 60, IHooks(address(o)));
    }

    function test_permissions_and_address_flags_identical() public view {
        assertEq(keccak256(abi.encode(n.getHookPermissions())), keccak256(abi.encode(o.getHookPermissions())));
        assertEq(uint160(address(n)) & Hooks.ALL_HOOK_MASK, uint160(address(o)) & Hooks.ALL_HOOK_MASK);
    }

    function _pm(address target, bytes memory data) internal returns (bool ok, bytes memory ret) {
        vm.prank(address(manager));
        (ok, ret) = target.call(data);
    }

    function _same(bytes memory dn, bytes memory dold) internal {
        (bool a, bytes memory ra) = _pm(address(n), dn);
        (bool b, bytes memory rb) = _pm(address(o), dold);
        assertEq(a, b, "success differs");
        assertEq(keccak256(ra), keccak256(rb), "return/revert data differs");
    }

    function _init(address sender, uint160 sqrtP, uint24 fee, int24 spacing) internal {
        PoolKey memory a = kn; PoolKey memory b = ko;
        a.fee = fee; b.fee = fee; a.tickSpacing = spacing; b.tickSpacing = spacing;
        _same(abi.encodeCall(IHooks.beforeInitialize, (sender, a, sqrtP)),
              abi.encodeCall(IHooks.beforeInitialize, (sender, b, sqrtP)));
    }

    function _config(uint256 s) internal pure returns (NewHook.LiquidConfig memory c) {
        uint256 r = uint256(keccak256(abi.encode(s)));
        bool raw = r % 5 == 0; // sometimes unconstrained to compare validation
        c.coreBandTicks = raw ? uint24(r >> 8) % 8000 : uint24(1 + (r >> 8) % 3000);
        c.specBandTicks = raw ? uint24(r >> 32) % 8000 : c.coreBandTicks + 1 + uint24((r >> 32) % (7000 - c.coreBandTicks));
        c.towardFeePips = uint24((r >> 56) % 20000);
        c.coreFeePips = c.towardFeePips + uint24((r >> 80) % 10000);
        c.specFeePips = c.coreFeePips + uint24((r >> 104) % 10000);
        c.maxFeePips = raw ? uint24(r >> 128) % 60000 : c.specFeePips + uint24((r >> 128) % (50001 - c.specFeePips));
        c.maxMarkAge = raw ? uint32(r >> 152) % 500 days : uint32(1 + (r >> 152) % 400 days);
        c.blockUnavailable = (r >> 190) & 1 == 1;
        c.blockOutsideSpec = (r >> 191) & 1 == 1;
        c.mevPipsPerGwei = uint24((r >> 192) % 60000);
        c.mevCapPips = uint24((r >> 216) % 60000);
    }

    function _oc(NewHook.LiquidConfig memory c) internal pure returns (OldHook.LiquidConfig memory) {
        return OldHook.LiquidConfig(c.coreBandTicks, c.specBandTicks, c.towardFeePips, c.coreFeePips, c.specFeePips,
            c.maxFeePips, c.maxMarkAge, c.blockUnavailable, c.blockOutsideSpec, c.mevPipsPerGwei, c.mevCapPips);
    }

    function _propose(NewHook.LiquidConfig memory c) internal returns (bool okN) {
        bool okO;
        (okN,) = address(n).call(abi.encodeCall(n.proposeLiquidConfig, (c)));
        (okO,) = address(o).call(abi.encodeCall(o.proposeLiquidConfig, (_oc(c))));
        assertEq(okN, okO, "config validation differs");
        assertEq(n.pendingLiquidConfigEta(), o.pendingLiquidConfigEta());
    }

    function _sameConfig() internal view {
        (, bytes memory a) = address(n).staticcall(abi.encodeWithSignature("liquidConfig()"));
        (, bytes memory b) = address(o).staticcall(abi.encodeWithSignature("liquidConfig()"));
        assertEq(keccak256(a), keccak256(b), "liquidConfig differs");
        (, a) = address(n).staticcall(abi.encodeWithSignature("pendingLiquidConfig()"));
        (, b) = address(o).staticcall(abi.encodeWithSignature("pendingLiquidConfig()"));
        assertEq(keccak256(a), keccak256(b), "pending differs");
    }

    function _sameViews() internal {
        (bool a, bytes memory ra) = address(n).staticcall(abi.encodeCall(n.latestMark, ()));
        (bool b, bytes memory rb) = address(o).staticcall(abi.encodeCall(o.latestMark, ()));
        assertEq(a, b);
        if (mark.fail()) {
            // T7b discards outside revert data. Assert this exact delta without weakening other comparisons.
            assertFalse(a);
            assertEq(ra, abi.encodeWithSelector(MWBoundedMarkRead.MarkUnavailable.selector));
            assertEq(rb, abi.encodeWithSignature("Error(string)", "unavailable"));
        } else {
            assertEq(keccak256(ra), keccak256(rb));
        }
        assertEq(n.isFresh(), o.isFresh());
        assertEq(n.oracleReady(), o.oracleReady());
        (bool f1, int24 t1) = n.liquidReference();
        (bool f2, int24 t2) = o.liquidReference();
        assertEq(f1, f2); assertEq(t1, t2);
    }

    function test_provider_revert_payload_is_the_only_mark_view_difference() public {
        _sameViews();
        mark.set(1e18, uint64(block.timestamp), true);
        _sameViews();
    }

    function _swapAll(SwapParams memory p) internal {
        _same(abi.encodeCall(IHooks.beforeSwap, (address(0xBAD), kn, p, bytes(""))),
              abi.encodeCall(IHooks.beforeSwap, (address(0xBAD), ko, p, bytes(""))));
        _same(abi.encodeCall(IHooks.afterSwap, (address(0xBAD), kn, p, BalanceDelta.wrap(0), bytes(""))),
              abi.encodeCall(IHooks.afterSwap, (address(0xBAD), ko, p, BalanceDelta.wrap(0), bytes(""))));
    }

    function testFuzz_initialize_equivalent(uint256 cs, int24 tickRaw, uint256 price, uint64 ageRaw, bool fail,
        bool asOther, bool staticFee, bool badSpacing) public {
        _propose(_config(cs)); // pre-init: instant on both or rejected on both
        _sameConfig();
        price = bound(price, 0, 1e40);
        mark.set(price, uint64(block.timestamp - bound(ageRaw, 0, 2 days)), fail);
        _sameViews();
        int24 t = int24(bound(int256(tickRaw), -887000, 887000));
        _init(asOther ? address(0xBEEF) : address(this), TickMath.getSqrtPriceAtTick(t),
            staticFee ? 3000 : 0x800000, badSpacing ? int24(0) : int24(60));
        assertEq(n.poolBound(), o.poolBound());
        _init(address(this), TickMath.getSqrtPriceAtTick(t), 0x800000, 60); // second attempt / rebind
    }

    function _bindBoth() internal {
        mark.set(1e18, uint64(block.timestamp), false);
        _init(address(this), uint160(1 << 96), 0x800000, 60);
        assertTrue(n.poolBound() && o.poolBound());
    }

    function testFuzz_swap_fee_block_mev_pause_equivalent(uint256 cs, int24 spotRaw, uint256 price, uint64 ageRaw,
        bool fail, uint8 chainSel, uint64 tip, uint64 base, bool dir, bool paused) public {
        _propose(_config(cs));
        _bindBoth();
        manager.setTick(int24(bound(int256(spotRaw), -887000, 887000)));
        mark.set(bound(price, 0, 1e40), uint64(block.timestamp - bound(ageRaw, 0, 9 days)), fail);
        uint256[4] memory chains = [uint256(31337), 8453, 84532, 1];
        vm.chainId(chains[chainSel % 4]);
        base = base % 1e15; tip = tip % (type(uint64).max - 1e15); vm.fee(base); vm.txGasPrice(uint256(base) + tip);
        if (paused) { n.pauseTrading(); o.pauseTrading(); }
        _sameViews();
        _swapAll(SwapParams(dir, -1, 0));
        _swapAll(SwapParams(!dir, 1e18, 0));
        // liquidity always open, never blocked by pause/mark
        ModifyLiquidityParams memory lp = ModifyLiquidityParams(-600, 600, 1e18, 0);
        _same(abi.encodeCall(IHooks.beforeAddLiquidity, (address(0x999), kn, lp, bytes(""))),
              abi.encodeCall(IHooks.beforeAddLiquidity, (address(0x999), ko, lp, bytes(""))));
        lp.liquidityDelta = -1e18;
        _same(abi.encodeCall(IHooks.beforeRemoveLiquidity, (address(0x999), kn, lp, bytes(""))),
              abi.encodeCall(IHooks.beforeRemoveLiquidity, (address(0x999), ko, lp, bytes(""))));
        // wrong pool on both
        PoolKey memory wn = kn; PoolKey memory wo = ko; wn.tickSpacing = 30; wo.tickSpacing = 30;
        _same(abi.encodeCall(IHooks.beforeSwap, (address(0xBAD), wn, SwapParams(dir, -1, 0), bytes(""))),
              abi.encodeCall(IHooks.beforeSwap, (address(0xBAD), wo, SwapParams(dir, -1, 0), bytes(""))));
    }

    function testFuzz_post_init_config_timelock_equivalent(uint256 cs, uint256 cs2, uint32 waitRaw, int24 spotRaw) public {
        _bindBoth();
        bool ok = _propose(_config(cs));
        vm.warp(block.timestamp + bound(waitRaw, 0, 4 days));
        (bool a,) = address(n).call(abi.encodeCall(n.confirmLiquidConfig, ()));
        (bool b,) = address(o).call(abi.encodeCall(o.confirmLiquidConfig, ()));
        assertEq(a, b, "confirm differs");
        if (!ok) assertFalse(a);
        _propose(_config(cs2)); // replacement resets eta identically
        _sameConfig();
        mark.set(1e18, uint64(block.timestamp), false);
        manager.setTick(int24(bound(int256(spotRaw), -9000, 9000)));
        _swapAll(SwapParams(true, -1, 0));
        _swapAll(SwapParams(false, -1, 0));
    }

    function test_authority_equivalent() public {
        vm.startPrank(address(0xCAFE));
        (bool a,) = address(n).call(abi.encodeCall(n.pauseTrading, ()));
        (bool b,) = address(o).call(abi.encodeCall(o.pauseTrading, ()));
        assertEq(a, b);
        (a,) = address(n).call(abi.encodeCall(n.proposeLiquidConfig, (_config(1))));
        (b,) = address(o).call(abi.encodeCall(o.proposeLiquidConfig, (_oc(_config(1)))));
        assertEq(a, b); assertFalse(a);
        (a,) = address(n).call(abi.encodeCall(n.resumeTrading, ()));
        (b,) = address(o).call(abi.encodeCall(o.resumeTrading, ()));
        assertEq(a, b); assertFalse(a);
        vm.stopPrank();
        vm.expectRevert(); n.renounceOwnership();
        vm.expectRevert(); o.renounceOwnership();
        // direct (non-PoolManager) callback calls rejected on both
        (a,) = address(n).call(abi.encodeCall(IHooks.beforeSwap, (address(1), kn, SwapParams(true, -1, 0), bytes(""))));
        (b,) = address(o).call(abi.encodeCall(IHooks.beforeSwap, (address(1), ko, SwapParams(true, -1, 0), bytes(""))));
        assertFalse(a || b);
    }

    function test_engine_binds_new_liquid_hook_and_rejects_appraisal_hook() public {
        _bindBoth();
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = address(manager); c.poolKey = kn; c.quoteAsset = quote; c.nonQuoteMark = address(mark);
        c.lifecycleModule = deployCode("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule");
        c.policy = address(new MintwareMarketPolicy(address(this))); c.initialOwner = address(this);
        c.tickLower = -600; c.tickUpper = 600; c.maxMarkAge = 90000;
        c.principalCap = 10000e18; c.minInitialContribution = 1e18; c.maxSpotMarkDeviationBps = 300; c.maxPositionBps = 8000;
        c.recenterEdgeTicks = 60; c.maxRecenterTickMove = 600; c.recenterCooldown = 3600;
        new MintwareMarketEngine(c); // control: new liquid hook binds
        ApprHook.Config memory cfg = ApprHook.Config(500, 1500, 1000, 3600, 7 days, 3000, 10000, 2000, 7 days);
        address appr = LiquidHookDeployment.deploy(vm.getCode("MintwareRwaAppraisalHook.sol:MintwareRwaAppraisalHook"),
            abi.encode(manager, address(this), address(this), cfg));
        c.poolKey.hooks = IHooks(appr);
        vm.expectRevert();
        new MintwareMarketEngine(c);
    }
}
