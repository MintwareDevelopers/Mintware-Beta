// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IYieldAdapter} from "../../src/vaults/IYieldAdapter.sol";
import {IMarketAdapterBinding} from "../../src/vaults/IMarketAdapterBinding.sol";
import {MintwareERC4626YieldAdapter} from "../../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MarketEngineFixture, MarketEngineCoreHarness} from "./MarketEngineCore.t.sol";
import {FractionSource} from "./AdapterFractionExit.t.sol";

abstract contract QuantityExitFixture is MarketEngineFixture {
    FractionSource src0;
    FractionSource src1;
    MintwareERC4626YieldAdapter a0;
    MintwareERC4626YieldAdapter a1;

    function setUp() public virtual override {
        super.setUp();
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        engine = new MarketEngineCoreHarness(_config(address(module)), address(module).codehash);
        src0 = new FractionSource(token0); src1 = new FractionSource(token1);
        a0 = new MintwareERC4626YieldAdapter(address(token0), address(src0), address(engine), address(this));
        a1 = new MintwareERC4626YieldAdapter(address(token1), address(src1), address(engine), address(this));
        engine.configureAdapters(address(a0), address(a1)); engine.activate();
        vm.startPrank(alice);
        token0.approve(address(engine), type(uint256).max); token1.approve(address(engine), type(uint256).max);
        vm.stopPrank();
        vm.startPrank(bob);
        token0.approve(address(engine), type(uint256).max); token1.approve(address(engine), type(uint256).max);
        vm.stopPrank();
    }

    function _portfolio(uint256 contribution) internal {
        _deposit(alice, contribution, contribution);
        _deposit(bob, contribution, contribution);
        engine.recallIdle(a0.totalAssets(), a1.totalAssets());
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
        engine.allocateIdle(token0.balanceOf(address(engine)) / 2, token1.balanceOf(address(engine)) / 2);
        assertGt(engine.positionLiquidity(), 0);
        assertGt(src0.balanceOf(address(a0)), 0);
        assertGt(token0.balanceOf(address(engine)), 0);
    }

}

contract MarketEngineQuantityExitTest is QuantityExitFixture {
    function testFuzz_unreadable_exit_conserves_each_quantity(uint96 amount, uint96 shareSeed, uint8 mode, bool total, bool both) public {
        _portfolio(bound(amount, 1e18, 1000e18));
        uint256 shares = bound(shareSeed, 1e12, engine.balanceOf(alice));
        uint256 supply = engine.totalSupply();
        uint256 f = Math.mulDiv(shares, 1e18, supply);
        uint256 held0 = src0.balanceOf(address(a0));
        uint256 held1 = src1.balanceOf(address(a1));
        uint256 cash0 = token0.balanceOf(address(engine));
        uint256 cash1 = token1.balanceOf(address(engine));
        uint128 lp = engine.positionLiquidity();
        uint256 before0 = token0.balanceOf(alice);
        uint256 before1 = token1.balanceOf(alice);
        // Snapshot the actual LP proceeds independently of the withdrawal implementation.
        uint256 snapshot = vm.snapshotState();
        vm.prank(address(engine));
        (uint256 lp0, uint256 lp1) = engine.removeLiquidityForExit(uint128(Math.mulDiv(lp, f, 1e18)));
        vm.revertToState(snapshot);
        src0.setFault(uint8(bound(mode, 1, 4)), total);
        if (both) src1.setFault(uint8(bound(mode, 1, 4)), total);
        // The fallback never calls the mark, even when it burns all requested shares.
        vm.mockCallRevert(address(mark), abi.encodeWithSignature("latestMark()"), "no mark");
        engine.pause();
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw{gas: 4_000_000}(shares, alice, 0, 0);
        assertEq(burned, shares);
        assertEq(engine.totalSupply(), supply - shares);
        assertEq(src0.balanceOf(alice), Math.mulDiv(held0, f, 1e18));
        assertEq(src1.balanceOf(alice), both ? Math.mulDiv(held1, f, 1e18) : 0);
        assertEq(engine.positionLiquidity(), lp - Math.mulDiv(lp, f, 1e18));
        assertEq(out0, Math.mulDiv(cash0, f, 1e18) + lp0);
        assertEq(out1, Math.mulDiv(cash1, f, 1e18) + lp1 + (both ? 0 : Math.mulDiv(held1, f, 1e18)));
        assertEq(token0.balanceOf(alice) - before0, out0);
        assertEq(token1.balanceOf(alice) - before1, out1);
        // Cross products avoid a rounding tolerance hiding dilution of remaining holders.
        assertGe(src0.balanceOf(address(a0)) * supply, held0 * engine.totalSupply());
        assertGe(src1.balanceOf(address(a1)) * supply, held1 * engine.totalSupply());
        assertGe(uint256(engine.positionLiquidity()) * supply, uint256(lp) * engine.totalSupply());
        assertGe(token0.balanceOf(address(engine)) * supply, cash0 * engine.totalSupply());
        assertGe(token1.balanceOf(address(engine)) * supply, cash1 * engine.totalSupply());
    }

    function test_adapter_oversized_and_odd_NAV_are_unreadable() public {
        _portfolio(100e18);
        bytes memory input = abi.encodeCall(IYieldAdapter.totalAssets, ());
        vm.mockCall(address(a0), input, abi.encode(uint256(1), uint256(2)));
        vm.mockCall(address(a1), input, hex"01");
        src0.setLimit(0); src1.setLimit(0);
        uint256 shares = engine.balanceOf(alice);
        uint256 expected0 = src0.balanceOf(address(a0)) / 2;
        uint256 expected1 = src1.balanceOf(address(a1)) / 2;
        vm.prank(alice);
        (uint256 burned,,) = engine.withdraw(shares, alice, 0, 0);
        assertEq(burned, shares);
        assertEq(src0.balanceOf(alice), expected0); assertEq(src1.balanceOf(alice), expected1);
    }

    function test_all_source_shares_is_a_valid_zero_underlying_exit() public {
        uint256 shares = _deposit(alice, 100e18, 100e18);
        src0.setFault(1, false); src1.setFault(2, false);
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw{gas: 4_000_000}(shares, alice, 0, 0);
        assertEq(burned, shares); assertEq(out0, 0); assertEq(out1, 0);
        assertEq(src0.balanceOf(alice), 100e18); assertEq(src1.balanceOf(alice), 100e18);
        assertEq(engine.totalSupply(), 0);
    }

    function test_deposits_and_allocation_remain_strict() public {
        _portfolio(100e18);
        src0.setFault(1, false);
        vm.prank(alice); vm.expectRevert(); engine.deposit(1e18, 1e18, 1);
        vm.expectRevert(); engine.allocateIdle(1e18, 0);
    }

    function test_minimum_underlying_output_rolls_back_source_share_transfer() public {
        uint256 shares = _deposit(alice, 100e18, 100e18);
        src0.setFault(1, false); src1.setFault(1, false);
        vm.prank(alice); vm.expectRevert(MintwareMarketEngineCore.ExitMinimumNotMet.selector);
        engine.withdraw(shares, alice, 1, 0);
        assertEq(engine.balanceOf(alice), shares); assertEq(src0.balanceOf(alice), 0);
    }

    function test_recovery_preserves_remaining_high_water_mark() public {
        marketPolicy.configure(address(engine), 0, 1000, 0);
        marketPolicy.configure(address(engine), 1, uint160(address(0xFEE)), 0);
        vm.warp(block.timestamp + 48 hours);
        marketPolicy.configure(address(engine), 0, 0, 1);
        marketPolicy.configure(address(engine), 1, 0, 1);
        mark.set(1e18, uint64(block.timestamp));
        _deposit(alice, 100e18, 0); _deposit(bob, 100e18, 0);
        token0.mint(address(src0), 100e18);
        src0.setFault(1, false);
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(shares, alice, 0, 0);
        assertEq(engine.feesOwed0(), 0);
        src0.setFault(0, false);
        engine.harvest();
        // Remaining half keeps half the original HWM: only its 50 assets of gain are taxable.
        assertApproxEqAbs(engine.feesOwed0(), 5e18, 1);
    }

    function test_incomplete_other_leg_preserves_all_claims_atomically() public {
        _portfolio(100e18);
        src0.setFault(1, false);
        // Restrict both the redeem output and the engine's idle/LP payout in token1.
        token1.freezeRecipient(alice);
        uint256 shares = engine.balanceOf(alice);
        uint256 held = src0.balanceOf(address(a0));
        uint128 liquidity = engine.positionLiquidity();
        vm.prank(alice); vm.expectRevert(); engine.withdraw(shares, alice, 0, 0);
        assertEq(engine.balanceOf(alice), shares);
        assertEq(src0.balanceOf(address(a0)), held); assertEq(src0.balanceOf(alice), 0);
        assertEq(engine.positionLiquidity(), liquidity);
    }
}

/// Stateful T9 extension: repeated exits with independently failing valuation views.
contract QuantityExitHandler is QuantityExitFixture {
    uint256 public exits;
    bool public violated;
    function setUp() public override {
        super.setUp();
        _seedRecoveryPortfolio();
    }
    function _seedRecoveryPortfolio() private {
        _deposit(alice, 100e18, 100e18); _deposit(bob, 100e18, 100e18);
        engine.recallIdle(a0.totalAssets(), a1.totalAssets());
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
        engine.allocateIdle(token0.balanceOf(address(engine)) / 2, token1.balanceOf(address(engine)) / 2);
    }
    function exit(uint96 seed, uint8 mode, bool who) external {
        address actor = who ? alice : bob;
        uint256 balance = engine.balanceOf(actor);
        if (balance == 0) return;
        uint256 shares = bound(seed, 1, balance);
        uint256 supply = engine.totalSupply();
        uint256 held0 = src0.balanceOf(address(a0));
        uint256 held1 = src1.balanceOf(address(a1));
        uint256 cash0 = token0.balanceOf(address(engine));
        uint256 cash1 = token1.balanceOf(address(engine));
        uint256 liquidity = engine.positionLiquidity();
        src0.setFault(uint8(bound(mode, 1, 4)), false);
        src1.setFault(uint8(bound(mode, 1, 4)), true);
        vm.prank(actor);
        try engine.withdraw{gas: 4_000_000}(shares, actor, 0, 0) returns (uint256 burned, uint256, uint256) {
            if (burned != shares) violated = true;
        } catch { violated = true; return; }
        uint256 remaining = engine.totalSupply();
        if (src0.balanceOf(address(a0)) * supply < held0 * remaining) violated = true;
        if (src1.balanceOf(address(a1)) * supply < held1 * remaining) violated = true;
        if (token0.balanceOf(address(engine)) * supply < cash0 * remaining) violated = true;
        if (token1.balanceOf(address(engine)) * supply < cash1 * remaining) violated = true;
        if (uint256(engine.positionLiquidity()) * supply < liquidity * remaining) violated = true;
        ++exits;
    }
}

contract MarketEngineQuantityInvariantTest is MarketEngineFixture {
    QuantityExitHandler handler;
    function setUp() public override {
        handler = new QuantityExitHandler(); handler.setUp();
        bytes4[] memory selectors = new bytes4[](1);
        selectors[0] = QuantityExitHandler.exit.selector;
        targetSelector(FuzzSelector(address(handler), selectors));
        targetContract(address(handler));
    }
    function invariant_quantity_exits_preserve_remaining_holdings() public view {
        // Each handler step asserts all five quantity buckets without a mark or valuation read.
        assertFalse(handler.violated());
    }
    function afterInvariant() public view { assertGt(handler.exits(), 0); }
}
