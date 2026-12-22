// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";
import {MarketEngineCoreHarness} from "../market-engine/MarketEngineCore.t.sol";
import {EngineTestToken, EngineTestAdapter, EngineTestMark} from "../market-engine/MarketEngineTestMocks.sol";

/// Parameterised rig in both currency orders: quote decimals d0, asset decimals d1, mark == floor(spot WAD).
contract T9SpotRounding is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    function quoteFirst() internal pure virtual returns (bool) { return true; }
    PoolManager pm;
    EngineTestToken t0;
    EngineTestToken t1;
    EngineTestMark mark;
    MarketEngineCoreHarness engine;
    PoolKey key;
    uint160 spot;
    uint8 d0;
    uint8 d1;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint256 salt;

    function _rig(uint8 dq, uint8 da, int24 tick, uint256 quoteSide) internal {
        d0 = dq; d1 = da; ++salt;
        if (!quoteFirst()) tick = -tick;
        address lo = address(uint160(0x1000 + salt * 2));
        address hi = address(uint160(type(uint160).max - 1000 - salt * 2));
        address quote = quoteFirst() ? lo : hi;
        address asset = quoteFirst() ? hi : lo;
        deployCodeTo("MarketEngineTestMocks.sol:EngineTestToken", abi.encode("Q", "Q", dq), quote);
        deployCodeTo("MarketEngineTestMocks.sol:EngineTestToken", abi.encode("A", "A", da), asset);
        // t0/t1 name quote/asset here, independently of PoolKey ordering.
        t0 = EngineTestToken(quote); t1 = EngineTestToken(asset);
        pm = new PoolManager(address(this));
        key = PoolKey(Currency.wrap(lo), Currency.wrap(hi), 3000, 60, IHooks(address(0)));
        spot = TickMath.getSqrtPriceAtTick(tick);
        pm.initialize(key, spot);
        mark = new EngineTestMark(asset, quote);
        mark.set(_markWad(), uint64(block.timestamp));
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = address(pm); c.poolKey = key; c.quoteAsset = quote; c.nonQuoteMark = address(mark);
        c.lifecycleModule = address(module); c.policy = address(new MintwareMarketPolicy(address(this)));
        c.initialOwner = address(this); c.tickLower = tick - 600; c.tickUpper = tick + 600;
        c.maxMarkAge = 1 days; c.maxSpotMarkDeviationBps = 500; c.minInitialContribution = 1;
        c.principalCap = type(uint256).max; c.maxPositionBps = 8000; c.recenterEdgeTicks = 120;
        c.maxRecenterTickMove = 600; c.recenterCooldown = 1 hours;
        engine = new MarketEngineCoreHarness(c, address(module).codehash);
        EngineTestAdapter a0 = new EngineTestAdapter(t0); EngineTestAdapter a1 = new EngineTestAdapter(t1);
        a0.bind(address(engine)); a1.bind(address(engine));
        engine.configureAdapters(quoteFirst() ? address(a0) : address(a1), quoteFirst() ? address(a1) : address(a0));
        engine.activate();
        address[2] memory who = [alice, bob];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(who[i]);
            t0.approve(address(engine), type(uint256).max); t1.approve(address(engine), type(uint256).max);
            vm.stopPrank();
        }
        // existing holders: quoteSide of quote plus an equal value of the asset
        uint256 assetSide = _assetForQuote(quoteSide);
        t0.mint(alice, quoteSide); t1.mint(alice, assetSide);
        vm.prank(alice); _deposit(quoteSide, assetSide);
        engine.recallIdle(quoteFirst() ? a0.totalAssets() : a1.totalAssets(), quoteFirst() ? a1.totalAssets() : a0.totalAssets());
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
    }

    function _deposit(uint256 quoteAmount, uint256 assetAmount) internal returns (uint256) {
        return engine.deposit(quoteFirst() ? quoteAmount : assetAmount, quoteFirst() ? assetAmount : quoteAmount, 1);
    }

    function _markWad() internal view returns (uint256) {
        return MWV4PositionMath.quoteValue(10 ** (uint256(d1) + 18 - d0), spot, quoteFirst());
    }
    function _assetForQuote(uint256 q) internal view returns (uint256) {
        // raw asset per raw quote = (sqrtP/2^96)^2
        return MWV4PositionMath.quoteValue(q, spot, !quoteFirst());
    }

    /// Bob deposits `amount` quote and immediately withdraws everything; gain valued at exact spot (floored, conservative).
    function _roundTrip(uint256 amount) internal returns (int256) {
        return _roundTripAmounts(amount, 0);
    }

    function _roundTripAmounts(uint256 amount, uint256 assetAmount) internal returns (int256 gain) {
        t0.mint(bob, amount); t1.mint(bob, assetAmount);
        uint256 b0 = t0.balanceOf(bob); uint256 b1 = t1.balanceOf(bob);
        vm.prank(bob); uint256 shares = _deposit(amount, assetAmount);
        vm.prank(bob); (uint256 burned,,) = engine.withdraw(shares, bob, 0, 0);
        assertEq(burned, shares, "complete exit");
        assertEq(engine.balanceOf(bob), 0, "all depositor shares burned");
        (uint160 afterSpot,,,) = IPoolManager(address(pm)).getSlot0(key.toId());
        assertEq(afterSpot, spot, "round trip leaves pool spot unchanged");
        uint256 out0 = t0.balanceOf(bob) + amount - b0;
        uint256 out1 = t1.balanceOf(bob) + assetAmount - b1;
        gain = int256(out0 + MWV4PositionMath.quoteValue(out1, spot, quoteFirst())) - int256(amount + MWV4PositionMath.quoteValue(assetAmount, spot, quoteFirst()));
        assertLe(gain, 0, "quote round trip must never gain at spot");
    }

    function rt(uint256 amount) external returns (int256) { require(msg.sender == address(this)); return _roundTrip(amount); }

    function _sweep(string memory label, uint8 dq, uint8 da, int24 tick, uint256 quoteSide, uint256[] memory amounts) internal {
        _rig(dq, da, tick, quoteSide);
        label;
        uint256 successes;
        for (uint256 i; i < amounts.length; ++i) {
            uint256 snap = vm.snapshotState();
            try this.rt(amounts[i]) returns (int256 gain) {
                assertLe(gain, 0, "no gain at any scale"); successes++;
            } catch (bytes memory reason) {
                // A one-wei contribution can round to zero shares under conservative entry.
                assertEq(reason, abi.encodeWithSelector(MintwareMarketEngineCore.ZeroShares.selector));
                assertEq(amounts[i], 1, "only the dust deposit may fail");
            }
            vm.revertToState(snap);
        }
        assertGe(successes, 6, "scaling cases must execute");
    }

    function _amts(uint256 unit) internal pure returns (uint256[] memory a) {
        a = new uint256[](7);
        a[0] = unit; a[1] = unit * 1e3; a[2] = unit * 1e6; a[3] = unit * 1e9; a[4] = unit * 1e12; a[5] = unit * 1e15; a[6] = unit * 1e18;
    }

    function test_scaling_18_18_price1() public {
        _sweep("18/18 p=1 nav=2e24", 18, 18, 0, 1_000_000e18, _amts(1));
    }
    function test_scaling_18_18_price1_nav_x1000() public {
        _sweep("18/18 p=1 nav=2e27", 18, 18, 0, 1_000_000_000e18, _amts(1));
    }
    function test_scaling_18_18_price_1e_minus9() public {
        // asset worth 1e-9 quote: raw asset/raw quote = 1e9 -> tick ~ 207233
        _sweep("18/18 p=1e-9", 18, 18, 207240, 1_000_000e18, _amts(1));
    }
    function test_scaling_usdc_token_price1() public {
        _sweep("6/18 p=$1", 6, 18, 276300, 1_000_000e6, _amts(1));
    }
    function test_scaling_usdc_token_price_1e_minus3() public {
        _sweep("6/18 p=$1e-3", 6, 18, 345420, 1_000_000e6, _amts(1));
    }
    function test_scaling_6_6_low_price() public {
        _sweep("6/6 p=1e-3", 6, 6, 69060, 1_000_000e6, _amts(1));
    }
    function rigBelowQuoteUnit() external {
        require(msg.sender == address(this));
        _rig(6, 6, 207240, 1_000_000e6);
    }
    function test_whole_asset_below_one_quote_unit_is_not_admitted() public {
        // The pinned lifecycle guard compares one whole asset in raw quote units.
        vm.expectRevert(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector);
        this.rigBelowQuoteUnit();
    }
    function test_scaling_18_6_price1() public {
        _sweep("18/6 p=1", 18, 6, -276300, 1_000_000e18, _amts(1));
    }
    function test_scaling_18_18_price_1e_minus12() public {
        _sweep("18/18 p=1e-12", 18, 18, 276300, 1_000_000e18, _amts(1));
    }
    function test_scaling_18_18_price_1e_minus15() public {
        // Keep the raw asset leg below PoolManager's int128 settlement limit.
        _sweep("18/18 p=1e-15", 18, 18, 345420, 1_000e18, _amts(1));
    }
    /// mark above / below spot by ~2% at p=1e-9
    function test_mark_gap_18_18_price_1e_minus9() public {
        _rig(18, 18, 207240, 1_000_000e18);
        uint256 m = _markWad();
        uint256[2] memory marks = [m * 102 / 100, m * 98 / 100];
        for (uint256 i; i < 2; ++i) {
            mark.set(marks[i], uint64(block.timestamp));
            uint256 snap = vm.snapshotState();
            int256 g = this.rt(1_000_000e18);
            emit log_named_int(i == 0 ? "mark +2%: gain on 1e24" : "mark -2%: gain on 1e24", g);
            vm.revertToState(snap);
        }
    }

    function testFuzz_low_price_contributions_do_not_gain(uint256 amountSeed, uint8 mode, uint8 markMode, uint8 decimalsMode) public {
        uint8 scenario = decimalsMode % 4;
        uint8 dq = scenario < 2 ? 18 : 6;
        uint8 da = scenario == 1 || scenario == 3 ? 6 : 18;
        int24 tick = scenario == 0 ? int24(276300) : scenario == 1 ? int24(-207240)
            : scenario == 2 ? int24(345420) : int24(69060);
        uint256 quoteSide = 1_000_000 * 10 ** uint256(dq);
        _rig(dq, da, tick, quoteSide);
        uint256 multiplier = markMode % 3 == 0 ? 100 : markMode % 3 == 1 ? 102 : 98;
        mark.set(_markWad() * multiplier / 100, uint64(block.timestamp));
        uint256 amount = bound(amountSeed, 10 ** uint256(dq), quoteSide);
        uint256 assetAmount = mode % 3 == 0 ? 0 : _assetForQuote(amount);
        uint256 quoteAmount = mode % 3 == 1 ? 0 : amount;
        assertLe(_roundTripAmounts(quoteAmount, assetAmount), 0);
    }

    /// Repeated round trips must remain non-profitable at very low asset prices.
    function test_compound_18_18_low_price() public {
        _rig(18, 18, 276300, 1_000_000e18);
        int256 total;
        uint256 g = gasleft();
        for (uint256 i; i < 10; ++i) total += _roundTrip(1_000_000e18);
        assertLe(total, 0, "low-price repeated round trips must not profit");
        emit log_named_uint("gas for 10 round trips", g - gasleft());
    }
    function test_compound_18_18() public {
        _rig(18, 18, 0, 1_000_000e18);
        int256 total;
        uint256 g = gasleft();
        for (uint256 i; i < 10; ++i) total += _roundTrip(1_000_000e18);
        assertLe(total, 0, "repeated round trips must not profit");
        emit log_named_uint("gas for 10 round trips", g - gasleft());
    }
}

contract T9SpotRoundingTokenFirst is T9SpotRounding {
    function quoteFirst() internal pure override returns (bool) { return false; }
}
