// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TestSwapRouter} from "../helpers/TestSwapRouter.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MarketEngineCoreHarness} from "../market-engine/MarketEngineCore.t.sol";
import {EngineTestToken, EngineTestAdapter, EngineTestMark} from "../market-engine/MarketEngineTestMocks.sol";
import {OldMarketEngineCore} from "./OldMarketEngineCore.sol";
import {OldLifecycleModule} from "./OldLifecycleModule.sol";

contract OldHarness is OldMarketEngineCore {
    constructor(MarketConfig memory c, bytes32 h) OldMarketEngineCore(c, false, h) {}
}

/// Differential: pre-T10 Core+module vs T10 Core+module, same pool/mark/inputs, for the moved functions.
contract T10Diff is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    PoolManager pm;
    PoolModifyLiquidityTest lp;
    TestSwapRouter router;
    EngineTestToken t0;
    EngineTestToken t1;
    EngineTestMark mark;
    PoolKey key;
    MintwareMarketPolicy policy;
    address newModule;
    address oldModule;
    address nE;
    address oE;
    EngineTestAdapter[2] na;
    EngineTestAdapter[2] oa;
    address alice = makeAddr("alice");

    function setUp() public {
        vm.warp(10 days);
        policy = new MintwareMarketPolicy(address(this));
        pm = new PoolManager(address(this));
        lp = new PoolModifyLiquidityTest(IPoolManager(address(pm)));
        router = new TestSwapRouter(IPoolManager(address(pm)));
        EngineTestToken a = new EngineTestToken("A", "A", 18);
        EngineTestToken b = new EngineTestToken("B", "B", 18);
        (t0, t1) = address(a) < address(b) ? (a, b) : (b, a);
        key = PoolKey(Currency.wrap(address(t0)), Currency.wrap(address(t1)), 3000, 60, IHooks(address(0)));
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
        t0.mint(address(this), 1e30); t1.mint(address(this), 1e30);
        t0.approve(address(lp), type(uint256).max); t1.approve(address(lp), type(uint256).max);
        t0.approve(address(router), type(uint256).max); t1.approve(address(router), type(uint256).max);
        lp.modifyLiquidity(key, ModifyLiquidityParams(-6000, 6000, 1_000_000e18, bytes32(0)), "");
        mark = new EngineTestMark(address(t1), address(t0));
        mark.set(1e18, uint64(block.timestamp));
        newModule = address(new MintwareMarketLifecycleModule());
        oldModule = address(new OldLifecycleModule());
    }

    function _cfg(address module) internal view returns (MintwareMarketEngineCore.MarketConfig memory c) {
        c.poolManager = address(pm); c.poolKey = key; c.quoteAsset = address(t0); c.nonQuoteMark = address(mark);
        c.lifecycleModule = module; c.policy = address(policy); c.initialOwner = address(this); c.tickLower = -600; c.tickUpper = 600;
        c.maxMarkAge = 1 days; c.maxSpotMarkDeviationBps = 500; c.minInitialContribution = 1e18;
        c.principalCap = 1e30; c.maxPositionBps = 8000; c.recenterEdgeTicks = 120;
        c.maxRecenterTickMove = 600; c.recenterCooldown = 1 hours;
    }

    function _fresh() internal {
        nE = address(new MarketEngineCoreHarness(_cfg(newModule), newModule.codehash));
        OldMarketEngineCore.MarketConfig memory oc = abi.decode(abi.encode(_cfg(oldModule)), (OldMarketEngineCore.MarketConfig));
        oE = address(new OldHarness(oc, oldModule.codehash));
        for (uint256 i; i < 2; ++i) {
            na[i] = new EngineTestAdapter(i == 0 ? t0 : t1); na[i].bind(nE);
            oa[i] = new EngineTestAdapter(i == 0 ? t0 : t1); oa[i].bind(oE);
        }
    }

    /// Call both with identical calldata (adapter args mapped per engine), compare success/returndata/events.
    function _same(address sender, bytes memory dn, bytes memory dold) internal returns (bool ok) {
        vm.recordLogs();
        vm.prank(sender); (bool a, bytes memory ra) = nE.call(dn);
        Vm.Log[] memory ln = vm.getRecordedLogs();
        vm.recordLogs();
        vm.prank(sender); (bool b, bytes memory rb) = oE.call(dold);
        Vm.Log[] memory lo = vm.getRecordedLogs();
        assertEq(a, b, "success differs");
        assertEq(keccak256(a ? _mapData(ra) : _mapRevert(ra)), keccak256(rb), "return/revert data differs");
        Vm.Log[] memory en = _engineLogs(ln, nE);
        Vm.Log[] memory eo = _engineLogs(lo, oE);
        assertEq(en.length, eo.length, "engine event count differs");
        for (uint256 i; i < en.length; ++i) {
            assertEq(en[i].topics.length, eo[i].topics.length);
            for (uint256 j; j < en[i].topics.length; ++j) assertEq(_map(en[i].topics[j]), eo[i].topics[j], "topic differs");
            assertEq(keccak256(_mapData(en[i].data)), keccak256(eo[i].data), "event data differs");
        }
        return a;
    }
    function _engineLogs(Vm.Log[] memory l, address e) internal pure returns (Vm.Log[] memory out) {
        uint256 n;
        for (uint256 i; i < l.length; ++i) if (l[i].emitter == e) ++n;
        out = new Vm.Log[](n); n = 0;
        for (uint256 i; i < l.length; ++i) if (l[i].emitter == e) out[n++] = l[i];
    }
    function _map(bytes32 w) internal view returns (bytes32) {
        if (w == bytes32(uint256(uint160(nE)))) return bytes32(uint256(uint160(oE)));
        for (uint256 i; i < 2; ++i) if (w == bytes32(uint256(uint160(address(na[i]))))) return bytes32(uint256(uint160(address(oa[i]))));
        return w;
    }
    function _mapRevert(bytes memory d) internal view returns (bytes memory out) {
        if (d.length < 36) return d;
        out = new bytes(d.length);
        for (uint256 i; i < 4; ++i) out[i] = d[i];
        for (uint256 i = 4; i + 32 <= d.length; i += 32) {
            bytes32 w; assembly ("memory-safe") { w := mload(add(add(d, 32), i)) }
            w = _map(w);
            assembly ("memory-safe") { mstore(add(add(out, 32), i), w) }
        }
    }
    function _mapData(bytes memory d) internal view returns (bytes memory out) {
        out = new bytes(d.length);
        for (uint256 i; i + 32 <= d.length; i += 32) {
            bytes32 w; assembly ("memory-safe") { w := mload(add(add(d, 32), i)) }
            w = _map(w);
            assembly ("memory-safe") { mstore(add(add(out, 32), i), w) }
        }
    }
    function _same(address sender, bytes memory d) internal returns (bool) { return _same(sender, d, d); }

    function _cfgAdapters(address sender, uint8 variant) internal returns (bool) {
        address n0 = address(na[0]); address n1 = address(na[1]); address o0 = address(oa[0]); address o1 = address(oa[1]);
        if (variant == 1) { n0 = address(0); o0 = address(0); }
        else if (variant == 2) { n1 = n0; o1 = o0; }
        else if (variant == 3) { (n0, n1) = (n1, n0); (o0, o1) = (o1, o0); } // wrong assets
        else if (variant == 4) { n0 = address(oa[0]); o0 = address(na[0]); } // bound to the other engine
        else if (variant == 5) { n0 = address(t0); o0 = address(t0); } // not an adapter
        else if (variant == 6) { n0 = alice; o0 = alice; } // no code
        return _same(sender,
            abi.encodeCall(MintwareMarketEngineCore.configureAdapters, (n0, n1)),
            abi.encodeCall(MintwareMarketEngineCore.configureAdapters, (o0, o1)));
    }

    function _state() internal view {
        MintwareMarketEngineCore n = MintwareMarketEngineCore(nE);
        OldMarketEngineCore o = OldMarketEngineCore(oE);
        assertEq(n.activated(), o.activated());
        assertEq(n.tickLower(), o.tickLower()); assertEq(n.tickUpper(), o.tickUpper());
        assertEq(n.positionLiquidity(), o.positionLiquidity());
        assertEq(n.lastRecenterAt(), o.lastRecenterAt());
        assertEq(address(n.adapter0()) == address(0), address(o.adapter0()) == address(0));
        assertEq(n.totalSupply(), o.totalSupply());
    }

    function testFuzz_configureAdapters_and_activate_equivalent(uint8 variant, bool asOther, uint8 actFault) public {
        _fresh();
        address sender = asOther ? alice : address(this);
        _same(sender, abi.encodeCall(MintwareMarketEngineCore.activate, ())); // before adapters
        _cfgAdapters(sender, variant % 7);
        _cfgAdapters(address(this), 0); // valid (or AlreadyActivated-style repeat)
        _cfgAdapters(address(this), 0); // second binding attempt
        actFault %= 4;
        if (actFault == 1) mark.set(1e18, uint64(block.timestamp - 2 days)); // stale
        if (actFault == 2) mark.set(2e18, uint64(block.timestamp)); // off-band
        if (actFault == 3) {
            vm.mockCallRevert(address(na[1]), abi.encodeWithSignature("totalAssets()"), "nav");
            vm.mockCallRevert(address(oa[1]), abi.encodeWithSignature("totalAssets()"), "nav");
        }
        _same(sender, abi.encodeCall(MintwareMarketEngineCore.activate, ()));
        _same(address(this), abi.encodeCall(MintwareMarketEngineCore.activate, ()));
        vm.clearMockedCalls();
        mark.set(1e18, uint64(block.timestamp));
        _same(address(this), abi.encodeCall(MintwareMarketEngineCore.activate, ()));
        _same(address(this), abi.encodeCall(MintwareMarketEngineCore.activate, ())); // AlreadyActivated
        _state();
    }

    function _ready() internal {
        _fresh();
        _cfgAdapters(address(this), 0);
        _same(address(this), abi.encodeCall(MintwareMarketEngineCore.activate, ()));
        t0.mint(alice, 1e24); t1.mint(alice, 1e24);
        vm.startPrank(alice);
        t0.approve(nE, type(uint256).max); t1.approve(nE, type(uint256).max);
        t0.approve(oE, type(uint256).max); t1.approve(oE, type(uint256).max);
        vm.stopPrank();
        _same(alice, abi.encodeCall(MintwareMarketEngineCore.deposit, (1000e18, 1000e18, 1)));
        MintwareMarketEngineCore(nE).recallIdle(na[0].totalAssets(), na[1].totalAssets());
        OldMarketEngineCore(oE).recallIdle(oa[0].totalAssets(), oa[1].totalAssets());
        _same(address(this), abi.encodeCall(MintwareMarketEngineCore.deployLiquidity, (0, 0, false, 0, 0, 0, 1)));
        _state();
    }

    function _toTick(int24 target) internal {
        (uint160 s,,,) = _slot0();
        uint160 limit = TickMath.getSqrtPriceAtTick(target);
        if (limit == s) return;
        bool zeroForOne = limit < s;
        router.swapTo(key, zeroForOne, 1e27, limit);
    }
    function _slot0() internal view returns (uint160 s, int24 t, uint24 a, uint24 b) {
        return IPoolManager(address(pm)).getSlot0(key.toId());
    }

    function testFuzz_recenter_equivalent(int24 rawTick, uint128 minLiq, uint32 wait1, bool paused, int24 rawTick2, bool anyone) public {
        _ready();
        int24 target = int24(bound(int256(rawTick), -1500, 1500));
        _toTick(target);
        (uint160 s,,,) = _slot0();
        mark.set(_markAt(s), uint64(block.timestamp));
        vm.warp(block.timestamp + bound(wait1, 0, 3 hours));
        mark.set(_markAt(s), uint64(block.timestamp));
        if (paused) { MintwareMarketEngineCore(nE).pause(); OldMarketEngineCore(oE).pause(); }
        uint128 ml = minLiq % 3 == 0 ? 0 : (minLiq % 3 == 1 ? 1 : uint128(bound(minLiq, 1, type(uint128).max)));
        address who = anyone ? alice : address(this);
        _same(who, abi.encodeCall(MintwareMarketEngineCore.recenter, (ml)));
        _state();
        // immediately again (cooldown) and after another move
        _same(who, abi.encodeCall(MintwareMarketEngineCore.recenter, (1)));
        vm.warp(block.timestamp + 2 hours);
        _toTick(int24(bound(int256(rawTick2), -3000, 3000)));
        (s,,,) = _slot0();
        mark.set(_markAt(s), uint64(block.timestamp));
        _same(who, abi.encodeCall(MintwareMarketEngineCore.recenter, (1)));
        _state();
        // the engine still works afterwards (unlock hash cleared)
        _same(address(this), abi.encodeCall(MintwareMarketEngineCore.harvest, ()));
        _state();
    }

    function _markAt(uint160 s) internal pure returns (uint256) {
        // quote = token0; price of token1 in token0 = 1/P
        return uint256(1 << 192) * 1e18 / (uint256(s) * uint256(s));
    }

    function test_module_entries_reject_direct_calls_and_bridges_reject_outsiders() public {
        _ready();
        vm.expectRevert(); MintwareMarketLifecycleModule(newModule).configureAdapters(address(1), address(2));
        vm.expectRevert(); MintwareMarketLifecycleModule(newModule).activate();
        vm.expectRevert(); MintwareMarketLifecycleModule(newModule).recenter(1, 0, 0);
        (bool ok,) = nE.call(abi.encodeWithSignature("lifecycleCollectFees()")); assertFalse(ok);
        (ok,) = nE.call(abi.encodeWithSignature("lifecycleCheckSpot()")); assertFalse(ok);
        (ok,) = nE.call(abi.encodeWithSignature("recenter(uint128,uint256,uint256)", 1, 0, 0)); assertFalse(ok);
        (ok,) = nE.call{value: 0}(abi.encodeCall(MintwareMarketEngineCore.recenter, (1)));
        (ok,) = payable(nE).call{value: 1}(abi.encodeCall(MintwareMarketEngineCore.recenter, (1))); assertFalse(ok);
    }

    function test_recenter_success_path_equivalent() public {
        _ready();
        _toTick(540);
        (uint160 s,,,) = _slot0();
        vm.warp(block.timestamp + 2 hours);
        mark.set(_markAt(s), uint64(block.timestamp));
        assertTrue(_same(alice, abi.encodeCall(MintwareMarketEngineCore.recenter, (1))), "recenter should succeed");
        assertTrue(MintwareMarketEngineCore(nE).tickLower() != -600, "moved");
        _state();
        assertTrue(_same(address(this), abi.encodeCall(MintwareMarketEngineCore.harvest, ())));
        assertFalse(_same(alice, abi.encodeCall(MintwareMarketEngineCore.recenter, (1))), "cooldown");
    }
}
