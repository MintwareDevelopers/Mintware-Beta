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
contract T9cLoss is Test {
    PoolManager pm;
    EngineTestToken q;
    EngineTestToken a;
    EngineTestMark mark;
    MarketEngineCoreHarness engine;
    PoolKey key;
    uint160 spot;
    uint8 dq;
    uint8 da;
    bool qFirst;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint256 salt;

    /// assetPerQuoteLog10: raw asset units per raw quote unit = 10**x (x may be negative via tick sign handled by caller)
    function _rig(uint8 dq_, uint8 da_, bool quoteFirst, int24 tickAssetPerQuote, uint256 quoteSide) internal {
        dq = dq_; da = da_; qFirst = quoteFirst; ++salt;
        address lo = address(uint160(0x1000 + salt * 2));
        address hi = address(uint160(type(uint160).max - 1000 - salt * 2));
        address qa = quoteFirst ? lo : hi;
        address aa = quoteFirst ? hi : lo;
        deployCodeTo("MarketEngineTestMocks.sol:EngineTestToken", abi.encode("Q", "Q", dq_), qa);
        deployCodeTo("MarketEngineTestMocks.sol:EngineTestToken", abi.encode("A", "A", da_), aa);
        q = EngineTestToken(qa); a = EngineTestToken(aa);
        pm = new PoolManager(address(this));
        key = PoolKey(Currency.wrap(lo), Currency.wrap(hi), 3000, 60, IHooks(address(0)));
        // price = token1/token0 raw; asset per quote raw = 1.0001^tickAssetPerQuote
        int24 tick = quoteFirst ? tickAssetPerQuote : -tickAssetPerQuote;
        spot = TickMath.getSqrtPriceAtTick(tick);
        pm.initialize(key, spot);
        mark = new EngineTestMark(aa, qa);
        mark.set(_spotWad(), uint64(block.timestamp));
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = address(pm); c.poolKey = key; c.quoteAsset = qa; c.nonQuoteMark = address(mark);
        c.lifecycleModule = address(module); c.policy = address(new MintwareMarketPolicy(address(this)));
        c.initialOwner = address(this); c.tickLower = tick - 600; c.tickUpper = tick + 600;
        c.maxMarkAge = 1 days; c.maxSpotMarkDeviationBps = 500; c.minInitialContribution = 1;
        c.principalCap = type(uint256).max; c.maxPositionBps = 8000; c.recenterEdgeTicks = 120;
        c.maxRecenterTickMove = 600; c.recenterCooldown = 1 hours;
        engine = new MarketEngineCoreHarness(c, address(module).codehash);
        EngineTestAdapter x0 = new EngineTestAdapter(EngineTestToken(lo)); EngineTestAdapter x1 = new EngineTestAdapter(EngineTestToken(hi));
        x0.bind(address(engine)); x1.bind(address(engine));
        engine.configureAdapters(address(x0), address(x1));
        engine.activate();
        address[2] memory who = [alice, bob];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(who[i]);
            q.approve(address(engine), type(uint256).max); a.approve(address(engine), type(uint256).max);
            vm.stopPrank();
        }
        uint256 assetSide = MWV4PositionMath.quoteValue(quoteSide, spot, !quoteFirst);
        q.mint(alice, quoteSide); a.mint(alice, assetSide);
        _dep(alice, quoteSide, assetSide);
        engine.recallIdle(x0.totalAssets(), x1.totalAssets());
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
    }
    function _dep(address who, uint256 qa, uint256 aa) internal returns (uint256) {
        vm.prank(who);
        return qFirst ? engine.deposit(qa, aa, 1) : engine.deposit(aa, qa, 1);
    }
    function _spotWad() internal view returns (uint256) {
        return MWV4PositionMath.quoteValue(10 ** (uint256(da) + 18 - dq), spot, qFirst);
    }
    function rt(uint256 amount, bool assetIn) external returns (int256 gain) {
        require(msg.sender == address(this));
        uint256 aIn = assetIn ? MWV4PositionMath.quoteValue(amount, spot, !qFirst) : 0;
        uint256 qIn = assetIn ? 0 : amount;
        q.mint(bob, qIn); a.mint(bob, aIn);
        uint256 bq = q.balanceOf(bob); uint256 ba = a.balanceOf(bob);
        uint256 shares = _dep(bob, qIn, aIn);
        vm.prank(bob); engine.withdraw(shares, bob, 0, 0);
        uint256 outQ = q.balanceOf(bob) + qIn - bq;
        uint256 outA = a.balanceOf(bob) + aIn - ba;
        uint256 inValue = qIn + MWV4PositionMath.quoteValue(aIn, spot, qFirst);
        gain = int256(outQ + MWV4PositionMath.quoteValue(outA, spot, qFirst)) - int256(inValue);
    }

    function _case(string memory label, uint8 dq_, uint8 da_, int24 tk, uint256 quoteSide, uint256 unit) internal {
        for (uint256 o; o < 2; ++o) {
            _rig(dq_, da_, o == 0, tk, quoteSide);
            for (uint256 side; side < 2; ++side) {
                for (uint256 e; e < 4; ++e) {
                    uint256 amt = unit * 10 ** (3 * e + 3); // unit*1e3 .. unit*1e12
                    uint256 snap = vm.snapshotState();
                    try this.rt(amt, side == 1) returns (int256 g) {
                        assertLe(g, 0, string.concat(label, ": round trip gained"));
                        // loss in parts per billion of the deposit
                        uint256 ppb = g < 0 ? uint256(-g) * 1e9 / amt : 0;
                        emit log_named_uint(string.concat(label, o == 0 ? " q0 " : " q1 ", side == 1 ? "assetIn " : "quoteIn ",
                            "amt=", vm.toString(amt), " loss ppb"), ppb);
                    } catch {
                        emit log_named_string(string.concat(label, " amt=", vm.toString(amt)), "reverted");
                    }
                    vm.revertToState(snap);
                }
            }
        }
    }

    // tick for "asset per quote raw" ratio r: log(r)/log(1.0001)
    function test_loss_18_18_p1() public { _case("18/18 p=1", 18, 18, 0, 1_000_000e18, 1e9); }
    function test_loss_18_18_p1e9() public { _case("18/18 p=1e-9", 18, 18, 207240, 1_000_000e18, 1e9); }
    function test_loss_18_18_p1e12() public { _case("18/18 p=1e-12", 18, 18, 276300, 1_000_000e18, 1e9); }
    function test_loss_6_18_p1() public { _case("6/18 p=$1", 6, 18, 276300, 1_000_000e6, 1e0); }
    function test_loss_6_18_p1e3() public { _case("6/18 p=$1e-3", 6, 18, 345420, 1_000_000e6, 1e0); }
}
