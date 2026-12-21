// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MintwareERC4626YieldAdapter} from "../../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketRecoveryModule} from "../../src/vaults/MintwareMarketRecoveryModule.sol";
import {MarketEngineFixture, MarketEngineCoreHarness} from "../market-engine/MarketEngineCore.t.sol";
import {QuantityExitFixture} from "../market-engine/MarketEngineQuantityExit.t.sol";

/// Healthy source whose valuation read is gas-heavy (e.g. a MetaMorpho vault walking several markets).
contract HeavySource is ERC4626 {
    uint256 public burn = 60_000;
    bool public frozen;
    constructor(IERC20 token) ERC20("Heavy", "HVY") ERC4626(token) {}
    function setBurn(uint256 b) external { burn = b; }
    function setFrozen(bool f) external { frozen = f; }
    function _spend() private view {
        uint256 start = gasleft();
        uint256 x;
        while (start - gasleft() < burn) { unchecked { ++x; } }
    }
    function totalAssets() public view override returns (uint256) {
        if (frozen) revert("paused");
        _spend(); return super.totalAssets();
    }
    function balanceOf(address account) public view override(ERC20, IERC20) returns (uint256) {
        if (frozen) revert("paused balances");
        return super.balanceOf(account);
    }
    function _update(address from, address to, uint256 v) internal override {
        if (frozen && from != address(0) && to != address(0)) revert("paused transfers");
        super._update(from, to, v);
    }
}

bytes32 constant QUANTITY_EXIT = keccak256("QuantityExit(address,uint256,uint256,uint256)");

abstract contract HeavyFixture is MarketEngineFixture {
    HeavySource s0;
    HeavySource s1;
    MintwareERC4626YieldAdapter h0;
    MintwareERC4626YieldAdapter h1;

    function setUp() public virtual override {
        super.setUp();
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        engine = new MarketEngineCoreHarness(_config(address(module)), address(module).codehash);
        s0 = new HeavySource(token0); s1 = new HeavySource(token1);
        s0.setBurn(0); s1.setBurn(0);
        h0 = new MintwareERC4626YieldAdapter(address(token0), address(s0), address(engine), address(this));
        h1 = new MintwareERC4626YieldAdapter(address(token1), address(s1), address(engine), address(this));
        engine.configureAdapters(address(h0), address(h1)); engine.activate();
        address[2] memory who = [alice, bob];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(who[i]);
            token0.approve(address(engine), type(uint256).max); token1.approve(address(engine), type(uint256).max);
            vm.stopPrank();
        }
        _deposit(alice, 100e18, 100e18); _deposit(bob, 100e18, 100e18);
        engine.recallIdle(h0.totalAssets(), h1.totalAssets());
        engine.deployLiquidity(0, 0, false, 0, 0, 0, 1);
        engine.allocateIdle(token0.balanceOf(address(engine)) / 2, token1.balanceOf(address(engine)) / 2);
    }

    function _recoveryEmitted(Vm.Log[] memory logs) internal view returns (bool) {
        for (uint256 i; i < logs.length; ++i) if (logs[i].emitter == address(engine) && logs[i].topics[0] == QUANTITY_EXIT) return true;
        return false;
    }
}

contract T11HeavyTest is HeavyFixture {
    function _healthyPricedExit(uint256 cost, bool cold) private {
        s0.setBurn(cost); s1.setBurn(cost);
        uint256 expected = s0.previewRedeem(s0.balanceOf(address(h0)));
        assertEq(h0.totalAssets(), expected);
        assertEq(h0.maxWithdrawable(), expected);
        uint256 nav = engine.totalNav();
        uint256 supply = engine.totalSupply();
        if (cold) { vm.cool(address(s0)); vm.cool(address(s1)); }
        assertGt(_deposit(alice, 1e18, 1e18), 0);
        assertGe(engine.totalNav() * supply, nav * engine.totalSupply(), "deposit diluted holders");
        uint256 shares = engine.balanceOf(bob) / 2;
        if (cold) { vm.cool(address(s0)); vm.cool(address(s1)); }
        vm.recordLogs();
        vm.prank(bob);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, bob, 0, 0);
        assertFalse(_recoveryEmitted(vm.getRecordedLogs()), "healthy source routed to recovery");
        assertEq(burned, shares); assertGt(out0, 0); assertGt(out1, 0);
        assertEq(s0.balanceOf(bob), 0); assertEq(s1.balanceOf(bob), 0);
    }

    /// Both endpoints and storage temperatures must allow real NAV deposits and priced exits.
    function test_gas_heavy_healthy_source_uses_priced_path() public {
        _healthyPricedExit(60_000, false);
        _healthyPricedExit(500_000, true);
    }

    function testFuzz_gas_heavy_healthy_source_uses_priced_path(uint32 cost, bool cold) public {
        _healthyPricedExit(bound(cost, 60_000, 500_000), cold);
    }

    /// The exit budget is not a limit on deposits or ordinary NAV/maxWithdrawable reads.
    function test_ordinary_valuation_has_no_exit_gas_cap() public {
        s0.setBurn(1_100_000);
        assertEq(h0.totalAssets(), s0.previewRedeem(s0.balanceOf(address(h0))));
        assertEq(h0.maxWithdrawable(), h0.totalAssets());
        assertGt(engine.totalNav(), 0);
        assertGt(_deposit(alice, 1e18, 1e18), 0);
    }

    function test_exit_probe_requires_its_full_gas_budget() public {
        uint256 shares = engine.balanceOf(bob);
        vm.prank(bob);
        vm.expectRevert(MintwareMarketRecoveryModule.InsufficientExitGas.selector);
        engine.withdraw{gas: 900_000}(shares, bob, 0, 0);
        assertEq(engine.balanceOf(bob), shares);
    }

    /// Retain the review's gas sweep, and cover a 500k valuation with cold and warm storage.
    function test_gas_sweep_cold_heavy_source_never_selects_recovery() public {
        _heavyGasSweep(true);
    }

    function test_gas_sweep_warm_heavy_source_never_selects_recovery() public {
        _heavyGasSweep(false);
    }

    function _heavyGasSweep(bool cold) private {
        s0.setBurn(500_000); s1.setBurn(500_000);
        uint256 shares = engine.balanceOf(bob) / 2;
        uint256 successes;
        for (uint256 g = 150_000; g <= 12_000_000; g += 131_071) {
            uint256 snap = vm.snapshotState();
            if (cold) { vm.cool(address(s0)); vm.cool(address(s1)); }
            else { h0.totalAssets(); h1.totalAssets(); }
            vm.recordLogs();
            vm.prank(bob);
            (bool ok,) = address(engine).call{gas: g}(
                abi.encodeCall(MintwareMarketEngineCore.withdraw, (shares, bob, 0, 0)));
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (ok) {
                ++successes;
                assertFalse(_recoveryEmitted(logs), "gas forced recovery");
                assertEq(s0.balanceOf(bob), 0); assertEq(s1.balanceOf(bob), 0);
            }
            vm.revertToState(snap);
        }
        assertGt(successes, 0, "sweep must include successful priced exits");
    }

    /// Accepted limit: without balances or transferable shares, preserve the entire unpaid claim.
    /// See lp-gateway.md "Accepted limits". Resuming the source restores normal withdrawals.
    function test_LIMIT_paused_source_blocks_entire_exit() public {
        uint256 held = s0.balanceOf(address(h0));
        uint256 cash0 = token0.balanceOf(address(engine));
        uint256 cash1 = token1.balanceOf(address(engine));
        uint128 liquidity = engine.positionLiquidity();
        uint256 supply = engine.totalSupply();
        s0.setFrozen(true);
        uint256 shares = engine.balanceOf(bob);
        vm.prank(bob); vm.expectRevert(MintwareMarketRecoveryModule.QuantityExitIncomplete.selector);
        engine.withdraw(shares, bob, 0, 0);
        vm.prank(bob); vm.expectRevert(MintwareMarketRecoveryModule.QuantityExitIncomplete.selector);
        engine.withdraw(shares / 10, bob, 0, 0);
        assertEq(engine.balanceOf(bob), shares); assertEq(engine.totalSupply(), supply);
        assertEq(token0.balanceOf(address(engine)), cash0); assertEq(token1.balanceOf(address(engine)), cash1);
        assertEq(engine.positionLiquidity(), liquidity);
        s0.setFrozen(false);
        assertEq(s0.balanceOf(address(h0)), held); assertEq(s0.balanceOf(bob), 0);
        vm.prank(bob);
        (uint256 burned,,) = engine.withdraw(shares, bob, 0, 0);
        assertEq(burned, shares);
    }

    function test_entry_points_gated() public {
        vm.expectRevert(); h0.withdrawFraction(1e18, address(this));
        vm.expectRevert(); h0.fractionTransfer(IERC20(address(token0)), address(this), 1);
        vm.expectRevert(); h0.redeemFraction(1, address(this));
        MintwareMarketLifecycleModule m = MintwareMarketLifecycleModule(address(engine.lifecycleModule()));
        vm.expectRevert(); m.quantityExit(1, 1, address(this));
        address helper = m.recoveryModule();
        vm.expectRevert(); MintwareMarketRecoveryModule(helper).quantityExit(1, 1, address(this));
        (bool ok,) = address(engine).call(abi.encodeCall(MintwareMarketLifecycleModule.quantityExit, (1, 1, address(this))));
        assertFalse(ok, "quantityExit not routable through the engine fallback");
    }
}

contract T11GasTest is QuantityExitFixture {
    /// A withdrawer controls the tx gas. With a HEALTHY source, no gas amount that lets the
    /// withdrawal succeed may select the recovery path (63/64 rule leaves too little after a starved read).
    function test_gas_sweep_cannot_force_recovery_on_healthy_source() public {
        _portfolio(100e18);
        uint256 shares = engine.balanceOf(alice) / 3;
        uint256 successes;
        for (uint256 g = 150_000; g <= 3_000_000; g += 7_919) {
            uint256 snap = vm.snapshotState();
            vm.recordLogs();
            vm.prank(alice);
            (bool ok,) = address(engine).call{gas: g}(abi.encodeCall(MintwareMarketEngineCore.withdraw, (shares, alice, 0, 0)));
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (ok) {
                ++successes;
                for (uint256 i; i < logs.length; ++i) {
                    if (logs[i].emitter == address(engine) && logs[i].topics.length != 0) {
                        assertTrue(logs[i].topics[0] != QUANTITY_EXIT, "gas forced recovery");
                    }
                }
            }
            vm.revertToState(snap);
        }
        emit log_named_uint("successful gas points", successes);
        assertGt(successes, 0);
    }

    /// Remaining holder's per-share quantity of every leg never decreases across repeated recovery exits.
    function testFuzz_remaining_per_share_quantity_non_decreasing(uint96 a, uint96 b, uint8 n) public {
        _portfolio(bound(a, 1e18, 500e18));
        src0.setFault(1, false);
        n = uint8(bound(n, 1, 6));
        for (uint256 i; i < n; ++i) {
            uint256 supply = engine.totalSupply();
            uint256 q0 = src0.balanceOf(address(a0)) * 1e18 / supply;
            uint256 q1 = src1.balanceOf(address(a1)) * 1e18 / supply;
            uint256 c0 = token0.balanceOf(address(engine)) * 1e18 / supply;
            uint256 l = uint256(engine.positionLiquidity()) * 1e18 / supply;
            uint256 bal = engine.balanceOf(alice);
            if (bal == 0) break;
            uint256 shares = i + 1 == n ? bal : bound(uint256(keccak256(abi.encode(b, i))), 1, bal);
            vm.prank(alice);
            try engine.withdraw(shares, alice, 0, 0) {} catch { continue; }
            uint256 s2 = engine.totalSupply();
            assertGe(src0.balanceOf(address(a0)) * 1e18 / s2 + 1, q0);
            assertGe(src1.balanceOf(address(a1)) * 1e18 / s2 + 1, q1);
            assertGe(token0.balanceOf(address(engine)) * 1e18 / s2 + 1, c0);
            assertGe(uint256(engine.positionLiquidity()) * 1e18 / s2 + 1, l);
        }
    }
}
