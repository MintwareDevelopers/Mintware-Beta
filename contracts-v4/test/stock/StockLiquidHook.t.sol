// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture, Mark, Sessions } from "./StockFixtures.sol";
import { MintwareLiquidHook as Hook } from "../../src/rwa/MintwareLiquidHook.sol";
import { IMarketAssetMark } from "../../src/vaults/IMarketAssetMark.sol";
import { LiquidSlotManager } from "../rwa/LiquidHook.t.sol";
import { LiquidHookDeployment } from "../rwa/LiquidHookDeployment.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { SwapParams, ModifyLiquidityParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

contract StockLiquidHookTest is StockFixture {
    Hook internal hook;
    LiquidSlotManager internal manager;
    PoolKey internal key;

    function setUp() public override {
        super.setUp();
        vm.chainId(31337);
        feed.set(1e8, vm.getBlockTimestamp());
        manager = new LiquidSlotManager();
        hook = _deploy(mark);
        _initialize();
    }

    function _deploy(Mark m) internal returns (Hook h) {
        h = Hook(
            LiquidHookDeployment.deploy(
                vm.getCode("MintwareLiquidHook.sol:MintwareLiquidHook"),
                abi.encode(
                    IPoolManager(address(manager)),
                    address(this),
                    address(this),
                    IMarketAssetMark(address(m))
                )
            )
        );
        // Match the mark's closed age, while retaining deliberately enabled legacy blocking switches.
        h.proposeLiquidConfig(
            Hook.LiquidConfig(500, 1500, 500, 3000, 10000, 50000, 3 days, true, true, 0, 0)
        );
    }

    function _initialize() internal {
        (address a, address b) = address(stock) < address(quote)
            ? (address(stock), address(quote))
            : (address(quote), address(stock));
        key = PoolKey(Currency.wrap(a), Currency.wrap(b), 0x800000, 60, IHooks(address(hook)));
        vm.prank(address(manager));
        hook.beforeInitialize(address(this), key, uint160(1 << 96));
    }

    function _fee(bool direction) internal returns (uint24) {
        vm.prank(address(manager));
        (,, uint24 f) = hook.beforeSwap(address(this), key, SwapParams(direction, -1, 0), "");
        return f & 0x3fffff;
    }

    function _apply(Hook.SessionConfig memory c) internal {
        hook.proposeSessionConfig(c);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        hook.confirmSessionConfig();
        feed.set(1e8, vm.getBlockTimestamp());
    }

    function test_allSessionFeesAnd24x7Closed() public {
        uint256[4] memory hours_ = [uint256(15), 10, 2, 6 * 24];
        Hook.SessionConfig memory c = hook.sessionConfig();
        for (uint256 i; i < 4; ++i) {
            vm.warp(MON + hours_[i] * 1 hours);
            feed.set(1e8, vm.getBlockTimestamp());
            assertEq(_fee(true), c.fees[i].baseFeePips);
            assertEq(_fee(false), c.fees[i].baseFeePips);
            manager.setTick(int24(c.fees[i].bandTicks));
            assertEq(_fee(false), c.fees[i].baseFeePips + c.fees[i].awaySurchargePips);
            assertEq(_fee(true), c.fees[i].baseFeePips);
            manager.setTick(0);
        }
        Mark.Config memory mc = _config();
        mc.feed24x7 = true;
        mark = new Mark(address(this), address(stock), address(quote), calendar, mc);
        hook = _deploy(mark);
        _initialize();
        assertTrue(hook.feed24x7());
        assertEq(_fee(true), c.fees[4].baseFeePips);
        manager.setTick(-int24(c.fees[4].bandTicks));
        assertEq(_fee(true), c.fees[4].baseFeePips + c.fees[4].awaySurchargePips);
    }

    function testFuzz_sessionFeesBandsAndTotalCap(
        uint8 session_,
        uint24 base_,
        uint24 away_,
        uint24 band_,
        int24 tick_,
        uint24 max_
    ) public {
        uint256 index = session_ % 5;
        if (index == 4) {
            Mark.Config memory mc = _config();
            mc.feed24x7 = true;
            mark = new Mark(address(this), address(stock), address(quote), calendar, mc);
            hook = _deploy(mark);
            _initialize();
        }
        Hook.SessionConfig memory c = hook.sessionConfig();
        c.reopenWindow = 0;
        uint24 base = uint24(bound(base_, 0, 10000));
        uint24 away = uint24(bound(away_, 0, 10000));
        uint24 band = uint24(bound(band_, 1, 5000));
        for (uint256 i; i < 5; ++i) {
            uint24 rank = uint24(i == 3 ? 4 : i == 4 ? 3 : i);
            c.fees[i] = Hook.SessionFee(base + rank * 1000, band + rank * 500, away + rank * 1000);
        }
        _apply(c);
        vm.mockCall(
            address(mark), abi.encodeWithSignature("session()"), abi.encode(index == 4 ? 3 : index)
        );
        uint24 cap = uint24(bound(max_, 0, 50000));
        hook.proposeLiquidConfig(
            Hook.LiquidConfig(500, 1500, 0, 0, 0, cap, 3 days, true, true, 0, 0)
        );
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        hook.confirmLiquidConfig();
        feed.set(1e8, vm.getBlockTimestamp());
        int24 tick = int24(bound(int256(tick_), -10000, 10000));
        manager.setTick(tick);
        uint256 distance = uint256(tick < 0 ? -int256(tick) : int256(tick));
        Hook.SessionFee memory s = c.fees[index];
        uint256 expected = s.baseFeePips + uint256(s.awaySurchargePips)
            * (distance > s.bandTicks ? s.bandTicks : distance) / s.bandTicks;
        assertEq(_fee(tick < 0), expected > cap ? cap : expected);
        assertEq(_fee(tick > 0), s.baseFeePips > cap ? cap : s.baseFeePips);
    }

    function testFuzz_reopenDirectionBoundAndExpiry(
        uint24 surcharge_,
        uint32 window_,
        int24 tick_,
        bool continuous
    ) public {
        if (continuous) {
            Mark.Config memory mc = _config();
            mc.feed24x7 = true;
            mark = new Mark(address(this), address(stock), address(quote), calendar, mc);
            hook = _deploy(mark);
            _initialize();
        }
        Hook.SessionConfig memory c = hook.sessionConfig();
        c.reopenWindow = uint32(bound(window_, 1, 1 days));
        c.reopenSurchargePips = uint24(bound(surcharge_, 0, 50000));
        _apply(c);
        uint256 open = MON + 7 days + 1 hours;
        vm.warp(open); // No closed-session trade or checkpoint.
        feed.set(1e8, open);
        int24 tick = int24(bound(int256(tick_), -887271, 887271));
        if (tick == 0) tick = 1;
        manager.setTick(tick);
        uint256 expected = uint256(c.fees[2].baseFeePips) + c.reopenSurchargePips;
        assertEq(_fee(tick > 0), expected > 50000 ? 50000 : expected);
        uint24 away = _fee(tick < 0);
        uint256 distance = uint256(tick < 0 ? -int256(tick) : int256(tick));
        Hook.SessionFee memory s = c.fees[2];
        assertEq(
            away,
            s.baseFeePips + uint256(s.awaySurchargePips)
                * (distance > s.bandTicks ? s.bandTicks : distance) / s.bandTicks
        );
        // A pre-reopen observation gets no gap fee, even if the mark still considers it fresh.
        feed.set(1e8, open - 1);
        assertEq(_fee(tick > 0), c.fees[2].baseFeePips);
        vm.warp(open + c.reopenWindow - 1);
        feed.set(1e8, vm.getBlockTimestamp());
        uint256 kind = uint256(mark.session());
        expected = uint256(c.fees[kind].baseFeePips) + c.reopenSurchargePips;
        assertEq(_fee(tick > 0), expected > 50000 ? 50000 : expected);
        manager.setTick(0);
        assertEq(_fee(true), c.fees[kind].baseFeePips); // At mark: neither direction closes a gap.
        manager.setTick(tick);
        vm.warp(open + c.reopenWindow);
        feed.set(1e8, vm.getBlockTimestamp());
        kind = uint256(mark.session());
        assertEq(_fee(tick > 0), c.fees[kind].baseFeePips);
    }

    function test_corporatePauseResumeAndManualPauseAreIndependent() public {
        stock.setPaused(true, false);
        hook.observeIssuerPause();
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(true);
        stock.setPaused(false, false);
        assertEq(_fee(true), 3000);
        stock.stage(4e18, vm.getBlockTimestamp() + 2 days);
        assertEq(_fee(true), 3000);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectRevert(Hook.CorporateActionPending.selector);
        _fee(false);
        vm.warp(vm.getBlockTimestamp() + 2 days + 1 hours);
        feed.set(2e8, vm.getBlockTimestamp());
        assertEq(_fee(false), 50000); // Swap deadline expired; deposit acknowledgment is separate.
        mark.acknowledgeCorporateAction(); // T17 requires permissionless action acknowledgment.
        assertFalse(hook.tradingPaused());
        _fee(false); // No hook resume transaction.
        hook.pauseTrading();
        stock.setPaused(false, true);
        stock.setPaused(false, false);
        vm.expectRevert(Hook.TradingIsPaused.selector);
        _fee(true);
        hook.resumeTrading();
        _fee(true);
    }

    function test_unavailableInputsFailOpenEvenWithLegacyBlockingEnabled() public {
        feed.set(0, vm.getBlockTimestamp());
        assertEq(_fee(true), 50000);
        feed.set(1e8, vm.getBlockTimestamp() - 1 hours - 1);
        assertEq(_fee(false), 50000);
        feed.set(1e8, vm.getBlockTimestamp() + 1);
        assertEq(_fee(true), 50000);
        feed.set(1e8, vm.getBlockTimestamp());
        vm.mockCallRevert(address(mark), abi.encodeWithSignature("latestMark()"), hex"01");
        assertEq(_fee(true), 50000);
        vm.clearMockedCalls();
        vm.mockCall(address(mark), abi.encodeWithSignature("session()"), abi.encode(uint256(9)));
        assertEq(_fee(true), 50000);
        vm.clearMockedCalls();
        vm.mockCall(address(mark), abi.encodeWithSignature("session()"), new bytes(65536));
        assertEq(_fee(true), 50000);
        vm.clearMockedCalls();
        vm.mockCallRevert(
            address(mark), abi.encodeWithSignature("swapPauseUntil()"), hex"01"
        );
        _fee(true);
        vm.clearMockedCalls();
        vm.mockCall(
            address(mark),
            abi.encodeWithSignature("swapPauseUntil()"),
            abi.encode(uint256(2))
        );
        _fee(false);
        vm.clearMockedCalls();
        vm.warp(MON + 7 days + 1 hours);
        feed.set(1e8, vm.getBlockTimestamp());
        manager.setTick(1);
        vm.mockCallRevert(
            address(calendar), abi.encodeWithSelector(calendar.latestOpen.selector), hex"01"
        );
        assertEq(_fee(true), 50000);
    }

    function testFuzz_staleAndZeroMarksFailOpenInEverySession(
        uint8 session_,
        uint32 age_,
        bool zero
    ) public {
        vm.mockCall(
            address(mark), abi.encodeWithSignature("session()"), abi.encode(uint256(session_ % 4))
        );
        uint256 age = bound(age_, 3 days + 1, 7 days);
        feed.set(zero ? int256(0) : int256(1e8), vm.getBlockTimestamp() - age);
        assertEq(_fee(true), 50000);
        assertEq(_fee(false), 50000);
    }

    function test_brokenGasExhaustingMarkStillAllowsSwap() public {
        // Outside reads have independent gas/returndata caps, including the new status selectors.
        vm.etch(address(mark), hex"5b600056");
        vm.prank(address(manager));
        (,, uint24 f) =
            hook.beforeSwap{ gas: 800_000 }(address(this), key, SwapParams(true, -1, 0), "");
        assertEq(f & 0x3fffff, 50000);
    }

    function test_stockMevAndReopenShareGlobalCap() public {
        hook.proposeLiquidConfig(
            Hook.LiquidConfig(500, 1500, 500, 3000, 10000, 20000, 3 days, true, true, 50000, 50000)
        );
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        hook.confirmLiquidConfig();
        vm.warp(MON + 7 days + 1 hours);
        feed.set(1e8, vm.getBlockTimestamp());
        manager.setTick(1);
        vm.chainId(8453);
        vm.fee(0);
        vm.txGasPrice(type(uint64).max);
        assertEq(_fee(true), 20000);
        assertLe(_fee(false), 20000);
        vm.chainId(31337);
        assertEq(_fee(true), 18000);
    }

    function test_sessionGovernanceReplacementHandoffAndPreinit() public {
        Hook h = _deploy(mark);
        Hook.SessionConfig memory c = h.sessionConfig();
        c.reopenSurchargePips = 123;
        h.proposeSessionConfig(c);
        assertEq(h.pendingSessionConfigEta(), 0);
        assertEq(h.sessionConfig().reopenSurchargePips, 123);
        uint256 start = vm.getBlockTimestamp();
        hook.proposeSessionConfig(c);
        vm.warp(start + 1 days);
        c.reopenSurchargePips = 456;
        hook.proposeSessionConfig(c);
        assertEq(hook.pendingSessionConfigEta(), start + 3 days);
        assertEq(hook.pendingSessionConfig().reopenSurchargePips, 456);
        vm.warp(start + 3 days - 1);
        vm.expectRevert(Hook.TimelockActive.selector);
        hook.confirmSessionConfig();
        address next = address(0xB0B);
        hook.transferOwnership(next);
        vm.prank(next);
        hook.acceptOwnership();
        vm.warp(start + 3 days);
        vm.expectRevert();
        hook.confirmSessionConfig();
        vm.prank(next);
        hook.confirmSessionConfig();
        assertEq(hook.sessionConfig().reopenSurchargePips, 456);
        assertEq(hook.pendingSessionConfigEta(), 0);
        vm.prank(next);
        vm.expectRevert(Hook.NothingPending.selector);
        hook.confirmSessionConfig();
    }

    function test_invalidSessionConfigs() public {
        Hook.SessionConfig memory c = hook.sessionConfig();
        c.fees[0].bandTicks = 0;
        vm.expectRevert(Hook.BadConfig.selector);
        hook.proposeSessionConfig(c);
        c = hook.sessionConfig();
        c.fees[3].bandTicks = 7001;
        vm.expectRevert(Hook.BadConfig.selector);
        hook.proposeSessionConfig(c);
        c = hook.sessionConfig();
        c.fees[3].baseFeePips = 50000;
        vm.expectRevert(Hook.BadConfig.selector);
        hook.proposeSessionConfig(c);
        c = hook.sessionConfig();
        c.fees[4].bandTicks = c.fees[3].bandTicks + 1;
        vm.expectRevert(Hook.BadConfig.selector);
        hook.proposeSessionConfig(c);
        c = hook.sessionConfig();
        c.reopenWindow = 1 days + 1;
        vm.expectRevert(Hook.BadConfig.selector);
        hook.proposeSessionConfig(c);
        c = hook.sessionConfig();
        c.reopenSurchargePips = 50001;
        vm.expectRevert(Hook.BadConfig.selector);
        hook.proposeSessionConfig(c);
        c = hook.sessionConfig();
        vm.prank(address(999));
        vm.expectRevert();
        hook.proposeSessionConfig(c);
    }

    function test_stockInitializationUsesSessionBand() public {
        vm.warp(MON + 6 days);
        feed.set(1e8, vm.getBlockTimestamp());
        Hook h = _deploy(mark);
        key.hooks = IHooks(address(h));
        vm.prank(address(manager));
        vm.expectRevert(Hook.InitOutsideCoreBand.selector);
        h.beforeInitialize(address(this), key, TickMath.getSqrtPriceAtTick(3001));
        vm.prank(address(manager));
        h.beforeInitialize(address(this), key, TickMath.getSqrtPriceAtTick(3000));
    }
}
