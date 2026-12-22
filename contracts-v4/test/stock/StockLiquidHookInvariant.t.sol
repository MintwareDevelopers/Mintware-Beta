// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture } from "./StockFixtures.sol";
import { MintwareLiquidHook as Hook } from "../../src/rwa/MintwareLiquidHook.sol";
import { RobinhoodStockMarketMark as Mark } from "../../src/vaults/RobinhoodStockMarketMark.sol";
import { IMarketAssetMark } from "../../src/vaults/IMarketAssetMark.sol";
import { EngineTestToken } from "../market-engine/MarketEngineTestMocks.sol";
import { LiquidHookDeployment } from "../rwa/LiquidHookDeployment.sol";
import { StdInvariant } from "forge-std/StdInvariant.sol";
import { Test } from "forge-std/Test.sol";
import { PoolManager } from "@uniswap/v4-core/src/PoolManager.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { BalanceDelta } from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import { ModifyLiquidityParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { PoolModifyLiquidityTest } from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import { PoolDonateTest } from "@uniswap/v4-core/src/test/PoolDonateTest.sol";

/// Stateful real-v4 liquidity and fee settlement; mark/session state changes across arbitrary time jumps.
/// Each attempt includes positive fee accrual, zero-delta collection, a complete removal and a re-add.
contract StockLiquidityHandler is StockFixture {
    Hook public hook;
    PoolKey internal key;
    PoolModifyLiquidityTest internal lp;
    PoolDonateTest internal donor;
    uint256 public attempts;
    uint256 public successes;
    uint256 public failures;
    uint256 public statesSeen;

    function initialize(bool continuous) external {
        super.setUp();
        vm.chainId(31337);
        feed.set(1e8, vm.getBlockTimestamp());
        Mark.Config memory c = _config();
        c.feed24x7 = continuous;
        mark = new Mark(address(this), address(stock), address(quote), calendar, c);
        PoolManager pm = new PoolManager(address(this));
        hook = Hook(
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
        (address a, address b) = address(stock) < address(quote)
            ? (address(stock), address(quote))
            : (address(quote), address(stock));
        key = PoolKey(Currency.wrap(a), Currency.wrap(b), 0x800000, 60, IHooks(address(hook)));
        pm.initialize(key, uint160(1 << 96));
        lp = new PoolModifyLiquidityTest(IPoolManager(address(pm)));
        donor = new PoolDonateTest(IPoolManager(address(pm)));
        stock.approve(address(lp), type(uint256).max);
        quote.approve(address(lp), type(uint256).max);
        stock.approve(address(donor), type(uint256).max);
        quote.approve(address(donor), type(uint256).max);
        stock.mint(address(this), 1e30);
        quote.mint(address(this), 1e30);
        lp.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e18, 0), "");
    }

    function exercise(uint8 state_, uint32 jump, bool manualPause) public {
        vm.clearMockedCalls();
        vm.warp(vm.getBlockTimestamp() + bound(jump, 0, 8 days));
        stock.setPaused(false, false);
        stock.stage(2e18, 0);
        feed.set(1e8, vm.getBlockTimestamp());
        if (manualPause) hook.pauseTrading();
        else hook.resumeTrading();
        uint256 state = state_ % 12;
        statesSeen |= 1 << state;
        if (state < 4) {
            vm.mockCall(address(mark), abi.encodeWithSignature("session()"), abi.encode(state));
        }
        if (state == 4) feed.set(0, vm.getBlockTimestamp());
        if (state == 5) feed.set(1e8, vm.getBlockTimestamp() - 4 days);
        if (state == 6) stock.setPaused(true, false);
        if (state == 7) stock.stage(4e18, vm.getBlockTimestamp() + 1 hours);
        if (state == 8) {
            vm.mockCallRevert(address(mark), abi.encodeWithSignature("latestMark()"), hex"01");
        }
        if (state == 9) {
            vm.mockCall(address(mark), abi.encodeWithSignature("session()"), new bytes(65536));
        }
        if (state == 10) {
            vm.mockCallRevert(
                address(mark), abi.encodeWithSignature("swapPauseUntil()"), hex"01"
            );
        }
        if (state == 11) {
            vm.mockCallRevert(
                address(calendar), abi.encodeWithSelector(calendar.latestOpen.selector), hex"01"
            );
        }
        ++attempts;
        // Catch at the action boundary so fail_on_revert=false cannot silently discard a failed exit.
        try this.checkLiquidity() {
            ++successes;
        } catch {
            ++failures;
        }
        vm.clearMockedCalls();
    }

    function checkLiquidity() external {
        require(msg.sender == address(this));
        donor.donate(key, 1e12, 1e12, "");
        uint256 beforeStock = stock.balanceOf(address(this));
        uint256 beforeQuote = quote.balanceOf(address(this));
        BalanceDelta fees = lp.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 0, 0), "");
        require(fees.amount0() > 0 && fees.amount1() > 0, "no fees collected");
        require(
            stock.balanceOf(address(this)) > beforeStock
                && quote.balanceOf(address(this)) > beforeQuote,
            "fees not delivered"
        );
        BalanceDelta principal =
            lp.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, -1e18, 0), "");
        require(principal.amount0() > 0 && principal.amount1() > 0, "no principal delivered");
        lp.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e18, 0), "");
    }
}

contract StockLiquidHookInvariantTest is StdInvariant, Test {
    StockLiquidityHandler internal five;
    StockLiquidityHandler internal seven;

    function setUp() public {
        five = new StockLiquidityHandler();
        five.initialize(false);
        seven = new StockLiquidityHandler();
        seven.initialize(true);
        bytes4[] memory selectors = new bytes4[](1);
        selectors[0] = StockLiquidityHandler.exercise.selector;
        targetContract(address(five));
        targetSelector(FuzzSelector(address(five), selectors));
        targetContract(address(seven));
        targetSelector(FuzzSelector(address(seven), selectors));
        for (uint8 i; i < 12; ++i) {
            five.exercise(i, 0, i % 2 == 0);
            seven.exercise(i, 0, i % 2 != 0);
        }
    }

    function invariant_everyStateAllowsRemovalCollectionAndReAdd() public view {
        assertEq(five.failures() + seven.failures(), 0);
        assertEq(five.attempts(), five.successes());
        assertEq(seven.attempts(), seven.successes());
    }

    function afterInvariant() public view {
        assertGt(five.successes() + seven.successes(), 24);
        assertEq(five.statesSeen(), 4095);
        assertEq(seven.statesSeen(), 4095);
    }

    function test_everyStateCollectsPositiveFeesAndRemovesRealLiquidity() public view {
        assertEq(five.successes(), 12);
        assertEq(seven.successes(), 12);
        assertEq(five.failures() + seven.failures(), 0);
    }
}
