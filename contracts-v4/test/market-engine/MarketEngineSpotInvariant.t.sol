// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";
import {IYieldAdapter} from "../../src/vaults/IYieldAdapter.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareERC4626YieldAdapter} from "../../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MockERC4626} from "../mocks/MockERC4626.sol";
import {MarketEngineFixture, MarketEngineCoreHarness} from "./MarketEngineCore.t.sol";
import {EngineTestToken, EngineTestMark} from "./MarketEngineTestMocks.sol";
import {TestSwapRouter} from "../helpers/TestSwapRouter.sol";

/// @dev Three bounded depositors plus one round-trip actor. Swaps and marks are independent.
/// Round trips are atomic: price movement/yield while holding shares is legitimate investment P&L.
contract MarketEngineSpotHandler is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    MintwareMarketEngineCore public engine;
    EngineTestToken public token0;
    EngineTestToken public token1;
    EngineTestMark public mark;
    IYieldAdapter public adapter0;
    IYieldAdapter public adapter1;
    IPoolManager public manager;
    TestSwapRouter public router;
    PoolKey public key;
    address[3] public actors;
    address public tripper;
    uint256 public trips;
    uint256 public swaps;
    uint256 public marks;
    uint256 public deposits;
    uint256 public exits;
    uint256 public staleExits;
    uint256 public ghostSpotIn;
    uint256 public ghostSpotOut;
    bool public profit;
    bool public dilution;
    bool public exitFailure;

    constructor(MintwareMarketEngineCore e, EngineTestMark m, TestSwapRouter r, PoolKey memory k,
        IYieldAdapter a0, IYieldAdapter a1)
    {
        engine = e; mark = m; router = r; key = k;
        manager = r.poolManager(); adapter0 = a0; adapter1 = a1;
        token0 = EngineTestToken(address(e.token0())); token1 = EngineTestToken(address(e.token1()));
        actors = [address(0x901), address(0x902), address(0x903)];
        tripper = address(0x904);
        for (uint256 i; i < 4; ++i) {
            address who = i == 3 ? tripper : actors[i];
            vm.startPrank(who);
            token0.approve(address(e), type(uint256).max);
            token1.approve(address(e), type(uint256).max);
            vm.stopPrank();
        }
        token0.approve(address(r), type(uint256).max);
        token1.approve(address(r), type(uint256).max);
    }

    function moveSpot(uint256 seed) public {
        int24 target = int24(int256(bound(seed, 0, 400))) - 200;
        (uint160 beforeSpot,,,) = manager.getSlot0(key.toId());
        uint160 limit = TickMath.getSqrtPriceAtTick(target);
        if (limit == beforeSpot) return;
        bool zeroForOne = limit < beforeSpot;
        (zeroForOne ? token0 : token1).mint(address(this), 100_000e18);
        router.swapTo(key, zeroForOne, 100_000e18, limit);
        swaps++;
        // No mark update here: exercise both signs of mark/spot divergence.
    }

    function updateMark(uint256 seed) public {
        mark.set(bound(seed, 0.98e18, 1.02e18), uint64(vm.getBlockTimestamp()));
        marks++;
    }

    function deposit(uint256 actorSeed, uint256 raw0, uint256 raw1) public {
        address who = actors[actorSeed % actors.length];
        uint256 a = bound(raw0, 0, 500e18);
        uint256 b = bound(raw1, 0, 500e18);
        if (a + b < 1e15) a += 1e15;
        engine.harvest();
        uint256 nav = engine.totalNav(); uint256 supply = engine.totalSupply();
        token0.mint(who, a); token1.mint(who, b);
        vm.prank(who); engine.deposit(a, b, 1);
        deposits++;
        if (supply != 0 && engine.totalNav() * supply < nav * engine.totalSupply()) dilution = true;
    }

    function roundTrip(uint256 seed, uint8 mode) public {
        uint256 amount = bound(seed, 1e15, 500e18);
        uint256 a = mode % 3 == 1 ? 0 : amount;
        uint256 b = mode % 3 == 0 ? 0 : amount;
        token0.mint(tripper, a); token1.mint(tripper, b);
        uint256 before0 = token0.balanceOf(tripper); uint256 before1 = token1.balanceOf(tripper);
        (uint160 spot,,,) = manager.getSlot0(key.toId());
        vm.prank(tripper); uint256 shares = engine.deposit(a, b, 1);
        vm.prank(tripper);
        (uint256 burned,,) = engine.withdraw(shares, tripper, 0, 0);
        uint256 out0 = token0.balanceOf(tripper) + a - before0;
        uint256 out1 = token1.balanceOf(tripper) + b - before1;
        uint256 valueIn = a + MWV4PositionMath.quoteValue(b, spot, true);
        uint256 valueOut = out0 + MWV4PositionMath.quoteValue(out1, spot, true);
        ghostSpotIn += valueIn; ghostSpotOut += valueOut; trips++;
        if (valueOut > valueIn) profit = true;
        if (burned != shares || engine.balanceOf(tripper) != 0) exitFailure = true;
    }

    function withdraw(uint256 actorSeed, uint16 bps, bool stale) public {
        address who = actors[actorSeed % actors.length];
        uint256 balance = engine.balanceOf(who);
        if (balance == 0) return;
        engine.harvest();
        uint256 nav = engine.totalNav(); uint256 supply = engine.totalSupply();
        uint256 shares = stale ? balance : balance * bound(bps, 1, 10_000) / 10_000;
        if (shares == 0) return;
        (uint256 price, uint64 observed) = mark.latestMark();
        if (stale) mark.set(0, 0); // No usable price at all; a complete exit must still deliver.
        uint256 before0 = token0.balanceOf(who); uint256 before1 = token1.balanceOf(who);
        vm.prank(who);
        try engine.withdraw(shares, who, 0, 0) returns (uint256 burned, uint256, uint256) {
            if (burned != shares) exitFailure = true;
            exits++;
            if (stale) staleExits++;
        } catch { exitFailure = true; }
        if (stale) mark.set(price, observed);
        uint256 paid = token0.balanceOf(who) - before0 + (token1.balanceOf(who) - before1) * price / 1e18;
        if (paid > nav * shares / supply) exitFailure = true;
        // LP amounts floor by one unit per leg; valuation buckets add one quote-unit floor.
        uint256 rounding = 2 + (price + 1e18 - 1) / 1e18;
        if ((engine.totalNav() + rounding) * supply < nav * engine.totalSupply()) dilution = true;
    }

    function assets() public view returns (uint256 a, uint256 b) {
        a = token0.balanceOf(address(engine)) + adapter0.totalAssets() - engine.feesOwed0();
        b = token1.balanceOf(address(engine)) + adapter1.totalAssets() - engine.feesOwed1();
        (uint160 spot,,,) = manager.getSlot0(key.toId());
        (uint256 p0, uint256 p1) = MWV4PositionMath.amountsForLiquidity(spot,
            TickMath.getSqrtPriceAtTick(engine.tickLower()), TickMath.getSqrtPriceAtTick(engine.tickUpper()),
            engine.positionLiquidity());
        return (a + p0, b + p1);
    }
}

abstract contract MarketEngineSpotInvariantBase is StdInvariant, MarketEngineFixture {
    MarketEngineSpotHandler internal handler;
    function realAdapters() internal pure virtual returns (bool);

    function setUp() public override {
        super.setUp();
        IYieldAdapter a0 = IYieldAdapter(address(adapter0));
        IYieldAdapter a1 = IYieldAdapter(address(adapter1));
        if (realAdapters()) {
            MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
            engine = new MarketEngineCoreHarness(_config(address(module)), address(module).codehash);
            a0 = new MintwareERC4626YieldAdapter(address(token0), address(new MockERC4626(IERC20(address(token0)))), address(engine), address(this));
            a1 = new MintwareERC4626YieldAdapter(address(token1), address(new MockERC4626(IERC20(address(token1)))), address(engine), address(this));
            engine.configureAdapters(address(a0), address(a1)); engine.activate();
            vm.startPrank(alice);
            token0.approve(address(engine), type(uint256).max); token1.approve(address(engine), type(uint256).max);
            vm.stopPrank();
        }
        _deposit(alice, 10_000e18, 10_000e18);
        engine.deployLiquidity(a0.totalAssets(), a1.totalAssets(), false, 0, 0, 0, 1);
        handler = new MarketEngineSpotHandler(engine, mark, swapRouter, key, a0, a1);
        // Deterministic witnesses: both swap directions, both mark offsets, every contribution shape.
        handler.moveSpot(1); handler.updateMark(1.02e18); handler.roundTrip(10e18, 0);
        handler.moveSpot(399); handler.updateMark(0.98e18); handler.roundTrip(10e18, 1);
        handler.roundTrip(10e18, 2); handler.deposit(0, 100e18, 100e18);
        handler.withdraw(0, 5000, false); handler.withdraw(0, 10_000, true);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](5);
        selectors[0] = handler.moveSpot.selector; selectors[1] = handler.updateMark.selector;
        selectors[2] = handler.roundTrip.selector; selectors[3] = handler.deposit.selector;
        selectors[4] = handler.withdraw.selector;
        targetSelector(FuzzSelector(address(handler), selectors));
    }

    function invariant_E3_round_trip_never_profits_at_pool_spot() public view {
        assertFalse(handler.profit());
        assertLe(handler.ghostSpotOut(), handler.ghostSpotIn());
    }
    function invariant_E1_E2_no_dilution_and_full_exits_deliver() public view {
        assertFalse(handler.dilution()); assertFalse(handler.exitFailure());
    }
    function invariant_E5_claims_backed_by_assets() public view {
        (uint256 a, uint256 b) = handler.assets();
        (uint256 p,) = mark.latestMark();
        assertLe(engine.totalNav(), a + b * p / 1e18);
        uint256 claims = engine.balanceOf(alice);
        for (uint256 i; i < 3; ++i) claims += engine.balanceOf(handler.actors(i));
        claims += engine.balanceOf(handler.tripper());
        assertEq(claims, engine.totalSupply());
    }
    function afterInvariant() public view {
        assertGe(handler.trips(), 3); assertGe(handler.swaps(), 2); assertGe(handler.marks(), 2);
        assertGt(handler.deposits(), 0); assertGt(handler.exits(), 0); assertGt(handler.staleExits(), 0);
    }
    function test_roundTrip_two_stage_spot_rounding_regression() public {
        // Minimized from the strict E3 campaign: a single quote round trip after setup.
        handler.roundTrip(2209, 3);
        invariant_E3_round_trip_never_profits_at_pool_spot();
    }
    function test_roundTrips_at_divergent_marks() public view {
        invariant_E3_round_trip_never_profits_at_pool_spot();
        invariant_E1_E2_no_dilution_and_full_exits_deliver();
        invariant_E5_claims_backed_by_assets();
    }
    function testFuzz_roundTrip_at_moving_spot(uint256 tickSeed, uint256 markSeed, uint256 amount, uint8 mode) public {
        handler.moveSpot(tickSeed); handler.updateMark(markSeed); handler.roundTrip(amount, mode);
        invariant_E3_round_trip_never_profits_at_pool_spot();
    }
}

contract MarketEngineSpotInvariantTest is MarketEngineSpotInvariantBase {
    function realAdapters() internal pure override returns (bool) { return false; }
}

contract MarketEngineERC4626InvariantTest is MarketEngineSpotInvariantBase {
    function realAdapters() internal pure override returns (bool) { return true; }
}
