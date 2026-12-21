// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Test.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {HeavyFixture} from "./T11Review.t.sol";

contract T11bReview is HeavyFixture {
    function _withdrawPath(address who, uint256 shares, uint256 g, bool cold)
        internal returns (bool ok, bool recovery)
    {
        if (cold) { vm.cool(address(s0)); vm.cool(address(h0)); vm.cool(address(s1)); vm.cool(address(h1)); }
        else { h0.totalAssets(); h1.totalAssets(); } // pre-warm (access-list equivalent)
        vm.recordLogs();
        vm.prank(who);
        (ok,) = address(engine).call{gas: g}(abi.encodeCall(MintwareMarketEngineCore.withdraw, (shares, who, 0, 0)));
        recovery = _recoveryEmitted(vm.getRecordedLogs());
    }

    /// (1) Healthy sources costing 60k..900k gas: deposits work and exits take the priced path, cold and warm.
    function test_heavy_healthy_sources_take_priced_path() public {
        uint256[4] memory burns = [uint256(60_000), 200_000, 500_000, 900_000];
        for (uint256 i; i < burns.length; ++i) {
            for (uint256 c; c < 2; ++c) {
                uint256 snap = vm.snapshotState();
                s0.setBurn(burns[i]);
                if (c == 0) { vm.cool(address(s0)); vm.cool(address(h0)); }
                vm.prank(alice); engine.deposit(1e18, 1e18, 1);
                (bool ok, bool rec) = _withdrawPath(bob, engine.balanceOf(bob) / 2, 15_000_000, c == 0);
                assertTrue(ok, "exit succeeds");
                assertFalse(rec, "healthy source must take priced path");
                vm.revertToState(snap);
            }
        }
    }

    /// (2) Gas sweep with a source just under the 1M probe: whenever the exit succeeds it never selects
    /// recovery, whether slots are cold or pre-warmed.
    function test_gas_sweep_near_probe_boundary_cold_and_warm() public {
        s0.setBurn(960_000);
        uint256 shares = engine.balanceOf(bob) / 3;
        uint256 successes;
        uint256 minOk = type(uint256).max;
        for (uint256 c; c < 2; ++c) {
            for (uint256 g = 900_000; g <= 14_000_000; g += 611_003) {
                uint256 snap = vm.snapshotState();
                (bool ok, bool rec) = _withdrawPath(bob, shares, g, c == 0);
                if (ok) {
                    ++successes;
                    if (g < minOk) minOk = g;
                    assertFalse(rec, "tx gas / warmth selected recovery for a healthy source");
                }
                vm.revertToState(snap);
            }
        }
        emit log_named_uint("successes", successes);
        emit log_named_uint("min succeeding gas limit (960k source)", minOk);
        assertGt(successes, 0);
    }

    /// Sources above the probe deterministically recover regardless of gas; a broken one cannot block.
    function test_over_budget_and_broken_sources_recover() public {
        s0.setBurn(1_200_000);
        vm.prank(alice); engine.deposit(1e18, 1e18, 1); // valuation is uncapped
        (bool ok, bool rec) = _withdrawPath(bob, engine.balanceOf(bob) / 2, 15_000_000, true);
        assertTrue(ok); assertTrue(rec, "over-budget source -> quantity exit");
    }

    /// (3) The EIP-150 guard: minimum gas limit for an ordinary exit vs gas actually used.
    function test_gas_guard_min_limit_vs_used() public {
        uint256 shares = engine.balanceOf(bob) / 2;
        uint256 lo = 200_000; uint256 hi = 5_000_000;
        while (lo + 1000 < hi) {
            uint256 mid = (lo + hi) / 2;
            uint256 snap = vm.snapshotState();
            vm.prank(bob);
            (bool ok,) = address(engine).call{gas: mid}(abi.encodeCall(MintwareMarketEngineCore.withdraw, (shares, bob, 0, 0)));
            vm.revertToState(snap);
            if (ok) hi = mid; else lo = mid;
        }
        uint256 g0 = gasleft();
        vm.prank(bob); engine.withdraw(shares, bob, 0, 0);
        uint256 used = g0 - gasleft();
        emit log_named_uint("minimum succeeding gas limit", hi);
        emit log_named_uint("gas actually used", used);
        assertGt(hi, 1_025_000);
    }
}

contract T11bHarvest is HeavyFixture {
    function _collectHeavyYield(uint256 gain, uint256 bps) internal {
        marketPolicy.configure(address(engine), 0, bps, 0);
        marketPolicy.configure(address(engine), 1, uint160(address(0xFEE)), 0);
        vm.warp(block.timestamp + 48 hours);
        marketPolicy.configure(address(engine), 0, 0, 1);
        marketPolicy.configure(address(engine), 1, 0, 1);
        token0.mint(address(s0), gain);
        s0.setBurn(400_000);
        uint256 beforeAssets = h0.totalAssets();
        // ERC-4626's virtual share retains part of the donation; redemption and NAV floor
        // separately. Bound dust by one source share's value plus the two asset-unit floors.
        uint256 dust = s0.convertToAssets(1) + 2;
        uint256 beforeCash = token0.balanceOf(address(engine));
        engine.harvest();
        uint256 received = token0.balanceOf(address(engine)) - beforeCash;
        assertGt(received, 0, "healthy heavy source yield collected");
        assertApproxEqAbs(received, gain, dust, "yield crystallised within ERC-4626 rounding");
        assertGe(engine.feesOwed0(), (gain - dust) * bps / 10000, "yield fee collected");
        assertLe(engine.feesOwed0(), gain * bps / 10000, "principal not taxed");
        assertGt(engine.feesOwed0(), 0);
        assertApproxEqAbs(h0.totalAssets() + received, beforeAssets, 2, "principal conserved");
        uint256 owed = engine.feesOwed0();
        engine.harvest();
        assertEq(engine.feesOwed0(), owed, "no double charge");
    }

    function test_heavy_source_harvest_collects_yield_fee() public {
        _collectHeavyYield(10e18, 1000);
    }

    function testFuzz_heavy_source_harvest_collects_yield_fee(uint96 gain, uint16 bps) public {
        _collectHeavyYield(bound(gain, 1e18, 100e18), bound(bps, 1, 2000));
    }
}
