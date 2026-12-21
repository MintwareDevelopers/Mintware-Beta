// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {OpeningFixture} from "../opening/MarketOpening.t.sol";
import {EngineTestToken} from "../market-engine/MarketEngineTestMocks.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketOpening} from "../../src/opening/MintwareMarketOpening.sol";
import {MintwareOpeningMarketEngine} from "../../src/opening/MintwareOpeningMarketEngine.sol";

/// T4b regressions: the independent review findings must remain fixed in both token orderings.
abstract contract T4Review is OpeningFixture {
    function _feeBal(address who, bool first) internal view returns (uint256) {
        return EngineTestToken(first ? address(engine.token0()) : address(engine.token1())).balanceOf(who);
    }

    function _claimFeeOf(address who, bool first) internal returns (uint256 amount) {
        uint256 b = _feeBal(who, first);
        vm.prank(who); amount = opening.claimTradingFees(first);
        assertEq(_feeBal(who, first) - b, amount);
    }

    function _rotateReserve(address to) internal {
        MintwareMarketPolicy pol = engine.policy();
        pol.configure(address(engine), 7, uint256(uint160(to)), 0);
        vm.warp(block.timestamp + 48 hours);
        pol.configure(address(engine), 7, 0, 1);
        assertEq(engine.reserveAddress(), to);
    }

    // Regression coverage for F1: reserve policy never gates an opening engine.
    function test_F1_reserve_rotation_cannot_veto_close() public {
        _commit(); _setEngine();
        _pair(alice, 40_000e6);
        _rotateReserve(address(opening));
        vm.warp(closesAt);
        opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
    }

    function test_F1b_reserve_rotation_cannot_freeze_claim_or_refund() public {
        _openWith(WALLET_CAP, WALLET_CAP);
        uint256 refund = opening.paid(bob) - opening.filled(bob);
        assertGt(refund, 0);
        _rotateReserve(bob);
        uint256 before = usdc.balanceOf(bob);
        vm.prank(bob); opening.claim();
        assertEq(usdc.balanceOf(bob) - before, refund);
        assertGt(engine.balanceOf(bob), 0);
        vm.prank(alice); opening.claim();
        uint256 original = engine.balanceOf(alice);
        uint256 shares = original / 2;
        vm.prank(alice); engine.approve(carol, shares);
        vm.prank(carol); engine.transferFrom(alice, bob, shares);
        assertEq(engine.balanceOf(alice), original - shares);
    }

    function test_F1c_reserve_rotation_cannot_block_adds() public {
        _openWith(40_000e6, 0);
        _rotateReserve(address(opening));
        vm.prank(carol);
        (, uint256 shares) = opening.add(1_000e6, type(uint256).max, 1);
        assertGt(shares, 0);
    }

    function test_refund_independent_of_failed_share_transfer_and_not_paid_twice() public {
        _openWith(WALLET_CAP, WALLET_CAP);
        uint256 refund = opening.paid(bob) - opening.filled(bob);
        uint256 before = usdc.balanceOf(bob);
        vm.mockCallRevert(address(engine), abi.encodeWithSelector(engine.transfer.selector), "share unavailable");
        vm.prank(bob); vm.expectRevert(); opening.claim();
        vm.prank(bob); assertEq(opening.claimRefund(), refund);
        assertEq(usdc.balanceOf(bob) - before, refund);
        assertFalse(opening.settled(bob));
        vm.prank(bob); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimRefund();
        vm.clearMockedCalls();
        vm.prank(bob); opening.claim();
        assertGt(engine.balanceOf(bob), 0);
        assertEq(usdc.balanceOf(bob) - before, refund);
        vm.prank(bob); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimRefund();
    }

    function test_missed_refund_is_independent_and_single_payment() public {
        _openWith(1_000e6, 0);
        vm.prank(alice); assertEq(opening.claimRefund(), 1_000e6);
        vm.prank(alice); opening.claim();
        assertEq(usdc.balanceOf(alice), 1_000_000e6);
        vm.prank(alice); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimRefund();
    }

    function testFuzz_refund_and_share_claim_order(uint256 a, uint256 b, bool refundFirst) public {
        a = bound(a, 55_000e6, WALLET_CAP);
        b = bound(b, 55_000e6, WALLET_CAP);
        _openWith(a, b);
        address[2] memory people = [alice, bob];
        for (uint256 i; i < people.length; ++i) {
            address who = people[i];
            uint256 before = usdc.balanceOf(who);
            uint256 expected = opening.paid(who) - opening.filled(who);
            if (refundFirst) { vm.prank(who); assertEq(opening.claimRefund(), expected); }
            vm.prank(who); opening.claim();
            assertEq(usdc.balanceOf(who) - before, expected);
            assertEq(engine.balanceOf(who), Math.mulDiv(opening.communityShares(), opening.filled(who), opening.totalFilled()));
            vm.prank(who); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimRefund();
        }
        assertEq(usdc.balanceOf(address(opening)), 0);
    }

    // F2: refuse finite principal caps, including the previously accepted exact bound.
    function test_F2_exact_principal_bound_is_rejected() public {
        _commit();
        MintwareMarketEngineCore.MarketConfig memory c = _engineConfig();
        c.principalCap = 2 * opening.cap();
        engine = _engineWith(c);
        vm.expectRevert(MintwareMarketOpening.PrincipalMustBeUncapped.selector);
        opening.setEngine(engine, address(a0), address(a1), address(this));
    }

    function test_F2_one_usdc_donation_cannot_veto_full_open() public {
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP); _pair(bob, WALLET_CAP);
        usdc.mint(address(engine), 1e6);
        vm.warp(closesAt); opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
    }

    function testFuzz_F2_donations_to_engine_or_adapter_cannot_veto_open(uint256 donation, bool quote, bool adapter) public {
        donation = bound(donation, 1, quote ? 1_000_000e6 : 10_000_000e18);
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP); _pair(bob, WALLET_CAP);
        address target = adapter ? (quote == quoteFirst() ? address(a0) : address(a1)) : address(engine);
        (quote ? usdc : tok).mint(target, donation);
        vm.warp(closesAt); opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
        vm.prank(alice); opening.claim();
        assertGt(engine.balanceOf(alice), 0);
    }

    // F3: later adds earn only plain pro-rata; the original position earns the team's portion.
    function test_F3_later_add_cannot_capture_team_bonus() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        vm.prank(carol); (, uint256 addedShares) = opening.add(400_000e6, type(uint256).max, 1);
        uint256 supply = engine.totalSupply();
        _swap(trader, true, 10_000e6);
        engine.harvest();
        uint256 fee = _escrow(quoteFirst());
        uint256 adderFee = _claimFeeOf(carol, quoteFirst());
        uint256 aliceFee = _claimFeeOf(alice, quoteFirst());
        assertLe(adderFee, Math.mulDiv(fee, addedShares, supply));
        assertGe(aliceFee, Math.mulDiv(fee, engine.balanceOf(alice), supply));
        assertLe(adderFee + aliceFee, fee);
        uint256 s = engine.balanceOf(carol);
        vm.prank(carol); engine.withdraw(s, carol, 0, 0);
    }

    function test_F3b_after_initial_exit_team_bonus_stays_in_escrow() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        uint256 s = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(s, alice, 0, 0);
        assertEq(opening.initialSharesRemaining(), 0);
        vm.prank(carol); opening.add(1e6, type(uint256).max, 1);
        _swap(trader, true, 10_000e6);
        engine.harvest();
        uint256 fee = _escrow(quoteFirst());
        uint256 got = _claimFeeOf(carol, quoteFirst());
        assertLe(got, Math.mulDiv(fee, engine.balanceOf(carol), engine.totalSupply()));
        assertGt(_escrow(quoteFirst()), fee * 99 / 100);
        vm.warp(opening.unlocksAt());
        vm.prank(team); opening.claimTeam();
        vm.prank(carol); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector);
        opening.claimTradingFees(quoteFirst());
        vm.prank(team); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector);
        opening.claimTradingFees(quoteFirst());
        assertEq(_escrow(quoteFirst()), fee - got, "unlock cannot release stranded bonus");
    }

    function _escrow(bool first) internal view returns (uint256) {
        return pm.balanceOf(address(opening), first ? key.currency0.toId() : key.currency1.toId());
    }

    function test_initial_eligibility_retires_on_transfer_and_cannot_be_restored() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        uint256 original = engine.balanceOf(alice);
        vm.prank(alice); engine.transfer(alice, original);
        vm.prank(alice); engine.transfer(bob, 0);
        assertEq(opening.initialSharesRemaining(), original);
        _swap(trader, true, 1_000e6);
        vm.prank(alice); engine.transfer(bob, original / 2);
        assertEq(opening.initialSharesRemaining(), original - original / 2);
        (uint256 units,,) = opening.initialPositions(bob);
        assertEq(units, 0);
        assertGt(_claimFeeOf(alice, quoteFirst()), 0, "earned bonus survives transfer");
        vm.prank(bob); engine.transfer(alice, original / 2);
        vm.prank(alice); opening.add(1_000e6, type(uint256).max, 1);
        (units,,) = opening.initialPositions(alice);
        assertEq(units, original - original / 2, "returns and adds never restore bonus units");
        vm.prank(alice); engine.transfer(bob, units);
        assertEq(opening.initialSharesRemaining(), 0, "initial units leave first");
    }

    function test_partial_delivery_retires_only_actual_burned_units() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        uint256 original = engine.balanceOf(alice);
        vm.mockCallRevert(address(tok), abi.encodeWithSelector(tok.transfer.selector, alice), "recipient frozen");
        vm.prank(alice); (uint256 burned,,) = engine.withdraw(original, alice, 0, 0);
        assertGt(burned, 0);
        assertLt(burned, original);
        (uint256 units,,) = opening.initialPositions(alice);
        assertEq(units, original - burned);
        assertEq(opening.initialSharesRemaining(), units);
        vm.clearMockedCalls();
    }

    function testFuzz_fee_split_conserves_escrow_and_bounds_each_class(
        uint256 a, uint256 b, uint256 addQuote, uint256 buy, uint256 sell, uint16 retireBps, bool withdraw
    ) public {
        a = bound(a, 20_000e6, WALLET_CAP);
        b = bound(b, 10_000e6, WALLET_CAP);
        addQuote = bound(addQuote, 1e6, 400_000e6);
        buy = bound(buy, 1e6, 5_000e6);
        sell = bound(sell, 10e18, 50_000e18);
        retireBps = uint16(bound(retireBps, 0, 5000));
        _openWith(a, b);
        vm.prank(alice); opening.claim();
        uint256 retired = engine.balanceOf(alice) * retireBps / 10000;
        if (retired != 0) {
            vm.prank(alice);
            if (withdraw) engine.withdraw(retired, alice, 0, 0);
            else engine.transfer(carol, retired);
        }
        vm.prank(carol); opening.add(addQuote, type(uint256).max, 1);
        uint256 supply = engine.totalSupply();
        _swap(trader, true, buy); _swap(trader, false, sell);
        engine.harvest();
        // Bob's original position has participated while still held by the opening.
        vm.prank(bob); opening.claim();
        for (uint256 leg; leg < 2; ++leg) {
            bool first = leg == 0;
            uint256 escrow = _escrow(first);
            uint256 adder;
            vm.prank(carol);
            try opening.claimTradingFees(first) returns (uint256 amount) { adder = amount; }
            catch (bytes memory reason) {
                assertEq(reason, abi.encodeWithSelector(MintwareMarketOpening.NothingToClaim.selector));
            }
            uint256 initialA = _claimFeeOf(alice, first);
            uint256 initialB = _claimFeeOf(bob, first);
            assertLe(adder, Math.mulDiv(escrow, engine.balanceOf(carol), supply), "adder <= plain pro-rata");
            assertGe(initialA, Math.mulDiv(escrow, engine.balanceOf(alice), supply), "initial A >= plain pro-rata");
            assertGe(initialB, Math.mulDiv(escrow, engine.balanceOf(bob), supply), "initial B >= plain pro-rata");
            assertLe(adder + initialA + initialB, escrow, "payouts <= escrow");
            assertEq(_escrow(first), escrow - adder - initialA - initialB);
        }
    }

    // ── things that should hold ─────────────────────────────────────────────────────────

    function test_H_claim_and_pair_blocked_during_partial_close() public {
        _commit(); _setEngine();
        for (uint256 i; i < 150; ++i) {
            address b = address(uint160(0x200000 + i));
            usdc.mint(b, 1_000e6);
            vm.startPrank(b); usdc.approve(address(opening), 1_000e6); opening.pair(1_000e6); vm.stopPrank();
        }
        vm.warp(closesAt); opening.close();
        assertEq(opening.closeCursor(), 100);
        vm.prank(address(uint160(0x200000)));
        vm.expectRevert(MintwareMarketOpening.WrongPhase.selector);
        opening.claim();
        vm.expectRevert(MintwareMarketOpening.NotClosable.selector);
        opening.abandon();
        opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
        uint256 sum;
        for (uint256 i; i < 150; ++i) {
            address b = address(uint160(0x200000 + i));
            sum += opening.filled(b);
            vm.prank(b); opening.claim();
        }
        assertEq(sum, opening.totalFilled());
        assertEq(usdc.balanceOf(address(opening)), 0);
    }

    /// Mixed sequence: transfers, adds, withdraws, swaps across the unlock, team claim. Every holder's
    /// fees on both legs must be claimable from escrow; the team (no other shares) gets nothing.
    function test_H_ledger_solvency_mixed_sequence() public {
        _openWith(30_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 3_000e6); _swap(trader, false, 25_000e18);
        uint256 half = engine.balanceOf(alice) / 2;
        vm.prank(alice); engine.transfer(carol, half);
        vm.prank(carol); opening.add(5_000e6, type(uint256).max, 1);
        _swap(trader, true, 1_234e6);
        uint256 cs = engine.balanceOf(carol) / 3;
        vm.prank(carol); engine.withdraw(cs, carol, 0, 0);
        _swap(trader, false, 11_111e18);
        vm.warp(opening.unlocksAt() - 1);
        _swap(trader, true, 777e6); // last lock-period swap
        vm.warp(opening.unlocksAt());
        _swap(trader, true, 5_000e6); // freezes before this swap
        vm.prank(team); opening.claimTeam();
        _swap(trader, false, 9_000e18);
        vm.prank(bob); opening.claim(); // late initial claim after freeze
        address[3] memory people = [alice, bob, carol];
        for (uint256 i; i < 3; ++i) {
            for (uint256 leg; leg < 2; ++leg) {
                vm.prank(people[i]);
                try opening.claimTradingFees(leg == 0) returns (uint256) {} catch {}
            }
        }
        vm.prank(team);
        vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector);
        opening.claimTradingFees(true);
        (,, uint256 o0, uint256 o1,,) = opening.rewards(team);
        assertEq(o0 + o1, 0);
        // escrow dust only
        emit log_named_uint("escrow0 left", pm.balanceOf(address(opening), key.currency0.toId()));
        emit log_named_uint("escrow1 left", pm.balanceOf(address(opening), key.currency1.toId()));
        assertLe(pm.balanceOf(address(opening), key.currency0.toId()), 10);
        assertLe(pm.balanceOf(address(opening), key.currency1.toId()), 10);
    }

    /// Exits keep working with the mark reverting and the engine paused, during and after the lock.
    function test_H_exit_unpausable_and_markless_across_boundary() public {
        _openWith(40_000e6, 10_000e6);
        vm.prank(alice); opening.claim();
        vm.prank(bob); opening.claim();
        _swap(trader, true, 2_000e6);
        opening.pauseEngine();
        vm.mockCallRevert(address(hook), abi.encodeWithSelector(hook.latestMark.selector), "no mark");
        uint256 s = engine.balanceOf(bob);
        vm.prank(bob); engine.withdraw(s, bob, 0, 0);
        assertGt(_claimFeeOf(bob, quoteFirst()), 0);
        vm.clearMockedCalls();
        vm.warp(opening.unlocksAt());
        vm.mockCallRevert(address(hook), abi.encodeWithSelector(hook.latestMark.selector), "no mark");
        s = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(s, alice, 0, 0); // first post-unlock op is an exit (freezes + collects)
        assertEq(engine.balanceOf(alice), 0);
        vm.clearMockedCalls();
        assertTrue(opening.feesFrozen());
    }

    /// Guardian: no second pause through any route; no pre-open pause.
    function test_H_guardian_single_pause() public {
        _commit(); _setEngine(); _pair(alice, 40_000e6);
        vm.expectRevert(); opening.pauseEngine(); // not opened
        vm.warp(closesAt); opening.close();
        opening.pauseEngine();
        vm.warp(block.timestamp + 1 days);
        opening.resumeEngine();
        vm.expectRevert(); opening.pauseEngine();
        vm.expectRevert(); engine.pause();
        assertEq(engine.maxPauseDuration(), 1 days);
    }
}

contract T4ReviewQuoteFirst is T4Review {
    function quoteFirst() internal pure override returns (bool) { return true; }
}

contract T4ReviewTokenFirst is T4Review {
    function quoteFirst() internal pure override returns (bool) { return false; }
}
