// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { Vm } from "forge-std/Vm.sol";
import { StockFixture, Mark, Sessions, StockFeed } from "./StockFixtures.sol";
import { MintwareMarketEngine } from "../../src/vaults/MintwareMarketEngine.sol";
import { MintwareMarketEngineCore } from "../../src/vaults/MintwareMarketEngineCore.sol";
import { MintwareMarketLifecycleModule } from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import { MintwareMarketPolicy } from "../../src/vaults/MintwareMarketPolicy.sol";
import { MintwareIdleYieldAdapter } from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import { MintwareLiquidHook } from "../../src/rwa/MintwareLiquidHook.sol";
import { IMarketAssetMark } from "../../src/vaults/IMarketAssetMark.sol";
import { PoolManager } from "@uniswap/v4-core/src/PoolManager.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { PoolSwapTest } from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { PoolIdLibrary } from "@uniswap/v4-core/src/types/PoolId.sol";
import { ModifyLiquidityParams, SwapParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { PoolModifyLiquidityTest } from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import { LiquidHookDeployment } from "../rwa/LiquidHookDeployment.sol";
import { EngineTestToken } from "../market-engine/MarketEngineTestMocks.sol";

contract StockEngineIntegrationTest is StockFixture {
    PoolManager internal pm;
    MintwareLiquidHook internal hook;
    MintwareMarketEngine internal engine;
    PoolKey internal key;
    EngineTestToken internal token0;
    EngineTestToken internal token1;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function setUp() public override {
        super.setUp();
        // Exercise Base admission as well as the Robinhood-compatible mark interface.
        vm.chainId(84532);
        feed.set(1e8, block.timestamp);
        StockFeed seq = new StockFeed();
        seq.set(0, block.timestamp);
        Mark.Config memory mc = _config();
        mc.sequencerFeed = address(seq);
        mc.sequencerGracePeriod = 1 hours;
        mark = new Mark(address(this), address(stock), address(quote), calendar, mc);
        pm = new PoolManager(address(this));
        hook = MintwareLiquidHook(
            LiquidHookDeployment.deploy(
                vm.getCode("MintwareLiquidHook.sol:MintwareLiquidHook"),
                abi.encode(
                    IPoolManager(address(pm)),
                    address(this),
                    address(this),
                    IMarketAssetMark(address(mark))
                )
            )
        );
        (token0, token1) = address(stock) < address(quote)
            ? (EngineTestToken(address(stock)), quote)
            : (quote, EngineTestToken(address(stock)));
        key = PoolKey(
            Currency.wrap(address(token0)),
            Currency.wrap(address(token1)),
            0x800000,
            60,
            IHooks(address(hook))
        );
        pm.initialize(key, uint160(1 << 96));
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = address(pm);
        c.poolKey = key;
        c.quoteAsset = address(quote);
        c.nonQuoteMark = address(mark);
        c.lifecycleModule = address(module);
        MintwareMarketPolicy policy = new MintwareMarketPolicy(address(this));
        c.policy = address(policy);
        c.initialOwner = address(this);
        c.tickLower = -600;
        c.tickUpper = 600;
        c.maxMarkAge = 3 days;
        c.maxSpotMarkDeviationBps = 500;
        c.minInitialContribution = 1e18;
        c.principalCap = 1_000_000e18;
        c.maxPositionBps = 8000;
        c.recenterEdgeTicks = 120;
        c.maxRecenterTickMove = 600;
        c.recenterCooldown = 1 hours;
        engine = new MintwareMarketEngine(c);
        policy.configure(address(engine), 1, uint160(address(this)), 0);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        policy.configure(address(engine), 1, 0, 1);
        feed.set(1e8, vm.getBlockTimestamp());
        MintwareIdleYieldAdapter a0 = new MintwareIdleYieldAdapter(
            address(token0), address(0), address(this), type(uint256).max
        );
        MintwareIdleYieldAdapter a1 = new MintwareIdleYieldAdapter(
            address(token1), address(0), address(this), type(uint256).max
        );
        a0.setVault(address(engine));
        a1.setVault(address(engine));
        engine.configureAdapters(address(a0), address(a1));
        engine.activate();
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? alice : bob;
            stock.mint(who, 100e18);
            quote.mint(who, 100e18);
            vm.startPrank(who);
            stock.approve(address(engine), type(uint256).max);
            quote.approve(address(engine), type(uint256).max);
            vm.stopPrank();
        }
    }

    function test_pendingSplitRefusesDepositsButPaysFullInKindExitFromRealPool() public {
        vm.prank(alice);
        uint256 shares = engine.deposit(100e18, 100e18, 1);
        engine.recallIdle(100e18, 100e18);
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
        assertGt(engine.positionLiquidity(), 0);
        // Shares remain transferable in the stock lane.
        vm.prank(alice);
        engine.transfer(bob, shares / 2);
        stock.stage(4e18, block.timestamp + 1 hours);
        vm.prank(bob);
        vm.expectRevert(Mark.CorporateActionPending.selector);
        engine.deposit(1e18, 1e18, 1);
        uint256 closureStart = block.timestamp + 48 hours;
        calendar.addClosure(uint64(closureStart), uint64(closureStart + 365 days));
        vm.warp(closureStart);
        assertTrue(mark.corporateActionPending());
        // A wrong calendar, paused trading and a pending action cannot gate add/remove/fee callbacks.
        hook.pauseTrading();
        PoolModifyLiquidityTest router = new PoolModifyLiquidityTest(IPoolManager(address(pm)));
        token0.mint(address(this), 10e18);
        token1.mint(address(this), 10e18);
        token0.approve(address(router), type(uint256).max);
        token1.approve(address(router), type(uint256).max);
        router.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e18, bytes32(0)), "");
        router.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 0, bytes32(0)), "");
        engine.pause();
        engine.claimFees();
        uint256 aStock = stock.balanceOf(alice);
        uint256 aQuote = quote.balanceOf(alice);
        uint256 aliceShares = engine.balanceOf(alice);
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(aliceShares, alice, 1, 1);
        assertEq(burned, aliceShares);
        assertGt(out0, 0);
        assertGt(out1, 0);
        assertGt(stock.balanceOf(alice), aStock);
        assertGt(quote.balanceOf(alice), aQuote);
        uint256 bobShares = engine.balanceOf(bob);
        vm.prank(bob);
        (burned, out0, out1) = engine.withdraw(bobShares, bob, 1, 1);
        assertEq(burned, bobShares);
        assertGt(out0, 0);
        assertGt(out1, 0);
        assertEq(engine.totalSupply(), 0);
    }

    function test_expiredActionAllowsRealMaxFeeSwapButStillRefusesEngineDeposit() public {
        vm.prank(alice);
        uint256 shares = engine.deposit(100e18, 100e18, 1);
        engine.recallIdle(100e18, 100e18);
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
        uint256 effective = vm.getBlockTimestamp() + 2 days;
        stock.stage(4e18, effective);
        vm.warp(effective + 30 days);
        vm.expectRevert(Mark.StaleFeed.selector);
        mark.acknowledgeCorporateAction();
        vm.prank(bob);
        vm.expectRevert(Mark.CorporateActionPending.selector);
        engine.deposit(1e18, 1e18, 1);
        PoolSwapTest router = new PoolSwapTest(IPoolManager(address(pm)));
        token0.mint(address(this), 1e18);
        token0.approve(address(router), type(uint256).max);
        vm.recordLogs();
        router.swap(key, SwapParams(true, -1e12, uint160((1 << 96) - 1e20)),
            PoolSwapTest.TestSettings(false, false), "");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool sawSwap;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(pm) && logs[i].topics[0] == keccak256(
                "Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)"
            )) {
                (,,,,, uint24 fee) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
                assertEq(fee, 50000);
                sawSwap = true;
            }
        }
        assertTrue(sawSwap, "real swap paid the fallback fee");
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, alice, 1, 1);
        assertEq(burned, shares);
        assertGt(out0, 0);
        assertGt(out1, 0);
    }

    function _reopenAtGap(uint256 bps, bool down) internal {
        vm.prank(alice);
        engine.deposit(10e18, 10e18, 1);
        // An independent LP makes the reopen price change an actual v4 swap.
        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(IPoolManager(address(pm)));
        PoolSwapTest router = new PoolSwapTest(IPoolManager(address(pm)));
        token0.mint(address(this), 100e18);
        token1.mint(address(this), 100e18);
        token0.approve(address(lp), type(uint256).max);
        token1.approve(address(lp), type(uint256).max);
        token0.approve(address(router), type(uint256).max);
        token1.approve(address(router), type(uint256).max);
        lp.modifyLiquidity(key, ModifyLiquidityParams(-887220, 887220, 1e18, bytes32(0)), "");
        vm.warp(MON + 6 days);
        assertEq(uint8(mark.session()), uint8(Sessions.Session.Closed));
        vm.warp(MON + 7 days + 1 hours); // first instant of Monday's overnight session
        assertEq(uint8(mark.session()), uint8(Sessions.Session.Overnight));
        uint256 raw = 1e8 * (down ? 10000 - bps : 10000 + bps) / 10000;
        feed.set(int256(raw), vm.getBlockTimestamp());
        uint256 ratioX192 = address(stock) < address(quote)
            ? (uint256(1) << 192) * raw / 1e8
            : (uint256(1) << 192) * 1e8 / raw;
        uint160 target = uint160(Math.sqrt(ratioX192));
        router.swap(
            key,
            SwapParams(target < uint160(1 << 96), -10e18, target),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        (uint160 actual,,,) =
            StateLibrary.getSlot0(IPoolManager(address(pm)), PoolIdLibrary.toId(key));
        assertEq(actual, target, "real swap reached the feed price");
        (uint256 price, uint64 at) = mark.latestMark();
        assertEq(price, raw * 1e10);
        assertEq(at, vm.getBlockTimestamp());
        uint256 supply = engine.totalSupply();
        vm.prank(bob);
        uint256 shares = engine.deposit(10e18, 10e18, 1);
        assertGt(shares, 0);
        assertEq(engine.totalSupply(), supply + shares);
    }

    function test_fivePercentReopenGapDepositsImmediately() public {
        _reopenAtGap(500, false);
    }

    function test_twentyPercentReopenGapDepositsImmediately() public {
        _reopenAtGap(2000, false);
    }

    function testFuzz_reopenGapDepositsImmediately(uint16 bps_, bool down) public {
        _reopenAtGap(bound(bps_, 1, 4000), down);
    }

    function _refuseSpotMismatch(uint256 bps, bool down) internal {
        vm.prank(alice);
        engine.deposit(10e18, 10e18, 1);
        feed.set(int256(1e8 * (down ? 10000 - bps : 10000 + bps) / 10000), vm.getBlockTimestamp());
        mark.latestMark(); // the fresh, plausible reading passes feed validity
        uint256 supply = engine.totalSupply();
        uint256 before0 = token0.balanceOf(bob);
        uint256 before1 = token1.balanceOf(bob);
        vm.prank(bob);
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        engine.deposit(10e18, 10e18, 1);
        assertEq(engine.totalSupply(), supply);
        assertEq(engine.balanceOf(bob), 0);
        assertEq(token0.balanceOf(bob), before0);
        assertEq(token1.balanceOf(bob), before1);
    }

    function test_freshFeedDisagreeingWithPoolIsRefused() public {
        _refuseSpotMismatch(2000, false);
    }

    function testFuzz_feedOutsideEngineSpotBandIsRefused(uint16 bps_, bool down) public {
        // 6% feed moves exceed the configured 5% band in either direction (denominator: mark).
        _refuseSpotMismatch(bound(bps_, 600, 4000), down);
    }

    function test_largeSpotMarkMismatchCannotGateFullExit() public {
        vm.prank(alice);
        uint256 shares = engine.deposit(10e18, 10e18, 1);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        feed.set(1.3e8, vm.getBlockTimestamp());
        engine.pause();
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, alice, 1, 1);
        assertEq(burned, shares);
        assertEq(out0, 10e18);
        assertEq(out1, 10e18);
    }

    function test_coldMarkReadFitsExistingHookBudget() public {
        vm.cool(address(mark));
        vm.cool(address(calendar));
        vm.cool(address(stock));
        vm.cool(address(feed));
        assertTrue(hook.isFresh());
        (uint256 price,) = hook.latestMark();
        assertEq(price, 1e18);
    }

    function test_emergencyAndMissingProbeCannotGatePoolExit() public {
        vm.prank(alice);
        uint256 shares = engine.deposit(100e18, 100e18, 1);
        engine.recallIdle(100e18, 100e18);
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
        assertGt(engine.positionLiquidity(), 0);
        uint64 now_ = uint64(vm.getBlockTimestamp());
        calendar.addEmergencyClosure(now_, now_ + 7 days);
        bytes4 selector = bytes4(keccak256("uiMultiplier()"));
        vm.mockCallRevert(address(stock), abi.encodeWithSelector(selector), "");
        mark.proposeDropProbes(4);
        vm.expectRevert(abi.encodeWithSelector(Mark.RequiredProbeFailed.selector, selector));
        mark.latestMark();
        engine.pause();
        hook.pauseTrading();
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, alice, 1, 1);
        assertEq(burned, shares);
        assertGt(out0, 0);
        assertGt(out1, 0);
        assertEq(engine.totalSupply(), 0);
    }

    function testFuzz_splitExitPreservesTokenQuantities(uint96 amount_) public {
        uint256 amount = bound(amount_, 1e18, 100e18);
        vm.prank(alice);
        uint256 shares = engine.deposit(amount, amount, 1);
        stock.stage(4e18, block.timestamp);
        vm.prank(bob);
        vm.expectRevert(Mark.CorporateActionPending.selector);
        engine.deposit(1e18, 1e18, 1);
        uint256 before0 = token0.balanceOf(alice);
        uint256 before1 = token1.balanceOf(alice);
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, alice, 1, 1);
        assertEq(burned, shares);
        assertEq(out0, amount);
        assertEq(out1, amount);
        assertEq(token0.balanceOf(alice) - before0, amount);
        assertEq(token1.balanceOf(alice) - before1, amount);
    }
}
