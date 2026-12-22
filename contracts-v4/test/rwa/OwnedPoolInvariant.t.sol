// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PermissionFlags} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/libraries/PermissionFlags.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";
import {MintwareRwaAppraisalHook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {OwnedPoolEngineFixture} from "./OwnedPoolEngine.t.sol";

/// Real permissioned pool, appraisal hook, owned engine and Idle adapters. Only the selected actions
/// are fuzzed. Unexpected reverts fail the campaign; successful action counters prevent vacuity.
abstract contract OwnedPoolInvariantHandler is OwnedPoolEngineFixture {
    using StateLibrary for IPoolManager;
    uint256 private constant SIGNER = 0xA991; // Public test fixture, never a deployed key.
    uint256 public posts;
    uint256 public trips;
    uint256 public swaps;
    uint256 public deposits;
    uint256 public staleExits;
    address public holder = address(0xA992);
    address public tripper = address(0xA993);


    function setUp() public override {
        super.setUp();
        hook.proposePriceSource(MintwareRwaAppraisalHook.PriceSource.SignedAppraisal, vm.addr(SIGNER));
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        hook.applyPriceSource();
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? holder : tripper;
            property.setEligible(who, true);
            checker.set(who, address(property), PermissionFlags.ALL_ALLOWED);
            vm.startPrank(who);
            property.approve(address(engine), type(uint256).max);
            usdc.approve(address(engine), type(uint256).max);
            vm.stopPrank();
        }
        post(40);
        _seed();
        trade(true, 10e6); trade(false, 1e17);
        roundTrip(100e6, 0); roundTrip(100e6, 1); roundTrip(100e6, 2);
        deposit(100e6);
        exit(true, 10000);
    }

    function post(uint256 seed) public {
        // At most 80 ticks per update, separated by a day: inside step/day/rolling limits.
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        int24 tick = initialTick + int24(int256(bound(seed, 0, 80))) - 40;
        uint64 at = uint64(vm.getBlockTimestamp());
        bytes32 report = keccak256(abi.encode("invariant appraisal", posts));
        uint256 nonce = ++posts;
        bytes32 digest = hook.appraisalDigest(tick, at, report, at + 30 days, nonce);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER, digest);
        hook.postAppraisal(tick, at, report, at + 30 days, nonce, abi.encodePacked(r, s, v));
        assertTrue(hook.isFresh());
        assertEq(hook.appraisalTick(), tick);
    }

    function trade(bool buy, uint256 seed) public {
        uint128 amount = uint128(buy ? bound(seed, 1e6, 50e6) : bound(seed, 1e16, 5e17));
        _trade(bob, !buy, amount);
        swaps++;
    }

    function deposit(uint256 seed) public {
        uint256 q = bound(seed, 1e6, 500e6);
        uint256 p = q * 1e10;
        property.mint(holder, p); usdc.mint(holder, q);
        _deposit(holder, p, q);
        deposits++;
    }

    function roundTrip(uint256 seed, uint8 mode) public {
        uint256 q = bound(seed, 1e6, 500e6);
        uint256 p = mode % 3 == 0 ? 0 : q * 1e10;
        if (mode % 3 == 1) q = 0;
        property.mint(tripper, p); usdc.mint(tripper, q);
        uint256 bp = property.balanceOf(tripper); uint256 bq = usdc.balanceOf(tripper);
        uint160 spot = spotPrice();
        _deposit(tripper, p, q);
        uint256 shares = engine.balanceOf(tripper);
        vm.prank(tripper); (uint256 burned,,) = engine.withdraw(shares, tripper, 0, 0);
        uint256 outP = property.balanceOf(tripper) + p - bp;
        uint256 outQ = usdc.balanceOf(tripper) + q - bq;
        assertEq(burned, shares);
        assertEq(spotPrice(), spot);
        assertLe(outQ + MWV4PositionMath.quoteValue(outP, spot, !propertyFirst()),
            q + MWV4PositionMath.quoteValue(p, spot, !propertyFirst()), "owned E3: no spot round-trip gain");
        trips++;
    }

    function spotPrice() public view returns (uint160 spot) {
        (spot,,,) = manager.getSlot0(PoolIdLibrary.toId(key));
    }

    function exit(bool stale, uint256 seed) public {
        uint256 shares = engine.balanceOf(holder);
        if (shares == 0) return;
        if (!stale) shares = Math.mulDiv(shares, bound(seed, 1, 10000), 10000);
        if (shares == 0) return;
        engine.harvest();
        (uint256 x, uint256 y) = assets();
        uint256 supply = engine.totalSupply();
        if (stale) vm.warp(vm.getBlockTimestamp() + 40 days);
        vm.prank(holder); (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, holder, 0, 0);
        assertLe(out0, Math.mulDiv(x, shares, supply));
        assertLe(out1, Math.mulDiv(y, shares, supply));
        assertEq(burned, shares, "staleness must not block an in-kind exit");
        if (stale) { staleExits++; post(40); }
    }

    function assets() public view returns (uint256 x, uint256 y) {
        (uint256 lp0, uint256 lp1) = MWV4PositionMath.amountsForLiquidity(spotPrice(),
            TickMath.getSqrtPriceAtTick(engine.tickLower()), TickMath.getSqrtPriceAtTick(engine.tickUpper()), engine.positionLiquidity());
        x = engine.token0().balanceOf(address(engine)) + idle0.totalAssets() + lp0 - engine.feesOwed0();
        y = engine.token1().balanceOf(address(engine)) + idle1.totalAssets() + lp1 - engine.feesOwed1();
    }

    /// Realize every outstanding holder claim and compare actual transfers with physical backing.
    function probeTotalClaims(bool stale) public {
        uint256 snap = vm.snapshotState();
        engine.harvest();
        (uint256 x, uint256 y) = assets();
        if (stale) vm.warp(vm.getBlockTimestamp() + 40 days);
        uint256 paid0;
        uint256 paid1;
        address[2] memory owners = [holder, alice];
        for (uint256 i; i < owners.length; ++i) {
            address who = owners[i];
            uint256 shares = engine.balanceOf(who);
            if (shares == 0) continue;
            uint256 before0 = engine.token0().balanceOf(who);
            uint256 before1 = engine.token1().balanceOf(who);
            vm.prank(who);
            (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, who, 0, 0);
            assertEq(burned, shares, "every claim exits in full without a fresh price");
            assertEq(out0, engine.token0().balanceOf(who) - before0);
            assertEq(out1, engine.token1().balanceOf(who) - before1);
            paid0 += out0;
            paid1 += out1;
        }
        assertLe(paid0, x, "token0 claims exceed assets");
        assertLe(paid1, y, "token1 claims exceed assets");
        assertEq(engine.totalSupply(), 0);
        assertEq(engine.positionLiquidity(), 0);
        assertTrue(vm.revertToState(snap));
    }

    function checkClaims() external view {
        assertEq(engine.totalSupply(), engine.balanceOf(alice) + engine.balanceOf(holder));
        (uint256 x, uint256 y) = assets();
        (uint256 price,) = hook.latestMark();
        uint256 nav = propertyFirst() ? y + Math.mulDiv(x, price, 1e30) : x + Math.mulDiv(y, price, 1e30);
        assertLe(engine.totalNav(), nav, "owned claims exceed held assets");
        assertEq(adapter.balanceOf(address(manager)), adapter.totalSupply());
        assertEq(property.balanceOf(address(adapter)), adapter.totalSupply() + 1);
    }
}

contract OwnedPoolAssetFirstHandler is OwnedPoolInvariantHandler {
    function propertyFirst() internal pure override returns (bool) { return true; }
}
contract OwnedPoolQuoteFirstHandler is OwnedPoolInvariantHandler {
    function propertyFirst() internal pure override returns (bool) { return false; }
}

abstract contract OwnedPoolInvariantBase is StdInvariant, Test {
    OwnedPoolInvariantHandler internal handler;
    function first() internal pure virtual returns (bool);
    function setUp() public {
        handler = first() ? OwnedPoolInvariantHandler(new OwnedPoolAssetFirstHandler()) : new OwnedPoolQuoteFirstHandler();
        handler.setUp();
        bytes4[] memory selectors = new bytes4[](5);
        selectors[0] = handler.post.selector; selectors[1] = handler.trade.selector;
        selectors[2] = handler.deposit.selector; selectors[3] = handler.roundTrip.selector;
        selectors[4] = handler.exit.selector;
        targetContract(address(handler)); targetSelector(FuzzSelector(address(handler), selectors));
    }
    function invariant_owned_pool_claims_and_strict_round_trips() public view virtual { handler.checkClaims(); }
    function testFuzz_owned_round_trip_and_stale_exit(uint256 appraisalSeed, uint256 amountSeed, uint8 mode) public {
        handler.post(appraisalSeed);
        handler.roundTrip(amountSeed, mode);
        handler.deposit(amountSeed);
        handler.exit(true, 10000);
        handler.checkClaims();
        handler.probeTotalClaims(true);
    }
    function test_all_holder_claims_are_backed() public {
        handler.probeTotalClaims(false);
        handler.probeTotalClaims(true);
    }
    function afterInvariant() public {
        handler.probeTotalClaims(true);
        assertGe(handler.trips(), 3); assertGe(handler.swaps(), 2);
        assertGt(handler.posts(), 0); assertGt(handler.deposits(), 0); assertGt(handler.staleExits(), 0);
    }
}
contract OwnedPoolAssetFirstInvariantTest is OwnedPoolInvariantBase {
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_owned_pool_claims_and_strict_round_trips() public view override { super.invariant_owned_pool_claims_and_strict_round_trips(); }
    function first() internal pure override returns (bool) { return true; }
}
contract OwnedPoolQuoteFirstInvariantTest is OwnedPoolInvariantBase {
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_owned_pool_claims_and_strict_round_trips() public view override { super.invariant_owned_pool_claims_and_strict_round_trips(); }
    function first() internal pure override returns (bool) { return false; }
}
