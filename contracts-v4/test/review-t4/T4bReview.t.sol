// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OpeningFixture} from "../opening/MarketOpening.t.sol";
import {EngineTestToken} from "../market-engine/MarketEngineTestMocks.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketOpening} from "../../src/opening/MintwareMarketOpening.sol";

/// Re-attack of the T4b fixes. Each test asserts the SAFE behaviour unless its name says otherwise.
abstract contract T4bReview is OpeningFixture {
    address dave = makeAddr("dave");

    function _leg() internal pure returns (bool) { return quoteFirst(); } // quote leg (buys pay quote fee)

    function _feeBal(address who, bool first) internal view returns (uint256) {
        return EngineTestToken(first ? address(engine.token0()) : address(engine.token1())).balanceOf(who);
    }

    /// Claim one leg; the only acceptable revert is NothingToClaim (any other => insolvency/bug).
    function _tryClaim(address who, bool leg) internal returns (uint256 got) {
        uint256 b = _feeBal(who, leg);
        vm.prank(who);
        try opening.claimTradingFees(leg) returns (uint256 a) {
            got = a;
            assertEq(_feeBal(who, leg) - b, a);
        } catch (bytes memory err) {
            assertEq(bytes4(err), MintwareMarketOpening.NothingToClaim.selector, "unexpected fee-claim revert");
        }
    }

    function _escrow(bool leg) internal view returns (uint256) {
        return pm.balanceOf(address(opening), (leg ? key.currency0 : key.currency1).toId());
    }

    function _rotateReserve(address to) internal {
        MintwareMarketPolicy pol = engine.policy();
        pol.configure(address(engine), 7, uint256(uint160(to)), 0);
        vm.warp(block.timestamp + 48 hours);
        pol.configure(address(engine), 7, 0, 1);
        assertEq(engine.reserveAddress(), to);
    }

    // ── F1 closed? ──────────────────────────────────────────────────────────────────────

    function test_F1_reserve_rotation_no_longer_vetoes_close_claim_or_add() public {
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP); _pair(bob, WALLET_CAP);
        _rotateReserve(address(opening));
        vm.warp(closesAt); opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
        vm.prank(carol); opening.add(1_000e6, type(uint256).max, 1);
        _rotateReserve(bob);
        vm.prank(bob); opening.claim();
        vm.prank(alice); engine.transfer(bob, 0);
        assertGt(engine.balanceOf(bob), 0);
    }

    // ── F2 closed? ──────────────────────────────────────────────────────────────────────

    function test_F2_finite_principal_rejected_and_donations_cannot_block_open() public {
        _commit();
        MintwareMarketEngineCore.MarketConfig memory c = _engineConfig();
        c.principalCap = type(uint256).max - 1;
        engine = _engineWith(c);
        a0.setVault(address(engine)); a1.setVault(address(engine));
        vm.expectRevert(MintwareMarketOpening.PrincipalMustBeUncapped.selector);
        opening.setEngine(engine, address(a0), address(a1), address(this));
    }

    function test_F2_large_one_sided_donations_before_close_do_not_block_open() public {
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP); _pair(bob, WALLET_CAP);
        usdc.mint(address(engine), 500_000e6);
        tok.mint(address(engine), 50_000_000e18);
        tok.mint(address(a0), 1e18); usdc.mint(address(a1), 1e6);
        vm.warp(closesAt); opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
    }

    // ── F3 closed? ──────────────────────────────────────────────────────────────────────

    function test_F3_sock_add_gets_only_liquidity_share() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        vm.prank(carol); (, uint256 sock) = opening.add(400_000e6, type(uint256).max, 1);
        uint256 supply = engine.totalSupply();
        _swap(trader, true, 10_000e6);
        engine.harvest();
        uint256 s = _tryClaim(carol, _leg());
        uint256 a = _tryClaim(alice, _leg());
        uint256 fee = s + a;
        emit log_named_uint("sock fee", s);
        emit log_named_uint("alice fee", a);
        assertLe(s, (fee * sock) / supply + 2, "sock above liquidity share");
        // alice (only original) gets her base + the whole team-attributable part
        assertApproxEqAbs(a, fee * (supply - sock) / supply, 3);
        uint256 bal = engine.balanceOf(carol);
        vm.prank(carol); engine.withdraw(bal, carol, 0, 0);
    }

    function test_F3_extreme_one_dollar_add_after_originals_exit_gets_only_pro_rata() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        uint256 s = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(s, alice, 0, 0);
        vm.prank(carol); opening.add(1e6, type(uint256).max, 1);
        _swap(trader, true, 10_000e6);
        engine.harvest();
        uint256 got = _tryClaim(carol, _leg());
        emit log_named_uint("fee to $1 adder", got);
        emit log_named_uint("initialSharesRemaining", opening.initialSharesRemaining());
        emit log_named_uint("escrow (unallocated)", _escrow(_leg()));
        assertLt(got, 1e4);
    }

    // ── variants of eligibility ─────────────────────────────────────────────────────────

    function test_V_partial_withdraw_retires_only_withdrawn_originals() public {
        _openWith(20_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        vm.prank(bob); opening.claim();
        uint256 half = engine.balanceOf(alice) / 2;
        vm.prank(alice); engine.withdraw(half, alice, 0, 0);
        (uint256 ap,,) = opening.initialPositions(alice);
        (uint256 bp,,) = opening.initialPositions(bob);
        assertEq(ap, engine.balanceOf(alice));
        assertEq(opening.initialSharesRemaining(), opening.communityShares() - half);
        _swap(trader, true, 10_000e6);
        uint256 fa = _tryClaim(alice, _leg());
        uint256 fb = _tryClaim(bob, _leg());
        emit log_named_uint("alice", fa); emit log_named_uint("bob", fb);
        assertApproxEqRel(fa * 2, fb, 0.001e18);
    }

    function test_V_transfer_and_back_loses_bonus_permanently() public {
        _openWith(20_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        vm.prank(bob); opening.claim();
        uint256 bal = engine.balanceOf(alice);
        vm.prank(alice); engine.transfer(carol, bal);
        vm.prank(carol); engine.transfer(alice, bal);
        (uint256 ap,,) = opening.initialPositions(alice);
        (uint256 cp,,) = opening.initialPositions(carol);
        assertEq(ap + cp, 0);
        uint256 supply = engine.totalSupply();
        _swap(trader, true, 10_000e6);
        uint256 fa = _tryClaim(alice, _leg());
        uint256 fb = _tryClaim(bob, _leg());
        uint256 fee = 100e6;
        assertApproxEqRel(fa, fee * bal / supply, 0.001e18);
        assertApproxEqRel(fb, fee * (supply - bal) / supply, 0.001e18);
    }

    function test_V_claimRefund_and_claim_orderings_no_double_pay() public {
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP); _pair(bob, WALLET_CAP);
        vm.warp(closesAt); opening.close();
        uint256 owed = opening.paid(alice) - opening.filled(alice);
        uint256 b0 = usdc.balanceOf(alice);
        vm.prank(alice); opening.claimRefund();
        vm.prank(alice); opening.claim();
        vm.prank(alice); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimRefund();
        vm.prank(alice); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claim();
        assertEq(usdc.balanceOf(alice) - b0, owed);
        uint256 c0 = usdc.balanceOf(bob);
        vm.prank(bob); opening.claim();
        vm.prank(bob); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimRefund();
        assertEq(usdc.balanceOf(bob) - c0, opening.paid(bob) - opening.filled(bob));
        vm.prank(carol); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimRefund();
        assertEq(usdc.balanceOf(address(opening)), 0);
    }

    function test_V_missed_claimRefund_then_claim_no_double_pay() public {
        _commit(); _setEngine();
        _pair(alice, 10_000e6);
        vm.warp(closesAt); opening.close();
        vm.prank(alice); opening.claimRefund();
        vm.prank(alice); try opening.claim() {} catch {}
        assertEq(usdc.balanceOf(alice), 1_000_000e6);
        assertEq(usdc.balanceOf(address(opening)), 0);
    }

    function test_V_never_claiming_original_matches_early_claimer() public {
        _openWith(20_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 3_000e6); _swap(trader, false, 30_000e18);
        uint256 a0_ = _tryClaim(alice, true);
        _swap(trader, true, 4_000e6);
        vm.warp(opening.unlocksAt());
        _swap(trader, true, 5_000e6); // post-lock
        vm.prank(team); opening.claimTeam();
        vm.prank(bob); opening.claim();
        uint256 a = a0_ + _tryClaim(alice, true);
        uint256 b = _tryClaim(bob, true);
        assertApproxEqAbs(a, b, 2);
        uint256 a1 = _tryClaim(alice, false);
        uint256 b1 = _tryClaim(bob, false);
        assertApproxEqAbs(a1, b1, 2);
        // team earns nothing from the ledger
        vm.prank(team); vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimTradingFees(true);
    }

    function test_V_original_holder_can_not_retain_bonus_via_transferFrom_or_self() public {
        _openWith(20_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        uint256 bal = engine.balanceOf(alice);
        vm.prank(alice); engine.approve(carol, bal);
        vm.prank(carol); engine.transferFrom(alice, dave, bal);
        (uint256 ap,,) = opening.initialPositions(alice);
        (uint256 dp,,) = opening.initialPositions(dave);
        assertEq(ap + dp, 0);
    }

    // ── solvency fuzz ───────────────────────────────────────────────────────────────────

    function testFuzz_ledger_solvency_random_sequence(uint256 seed) public {
        _openWith(30_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        address[3] memory holders = [alice, carol, dave];
        for (uint256 i; i < 12; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 op = r % 7;
            address h = holders[(r >> 8) % 3];
            address h2 = holders[(r >> 16) % 3];
            uint256 frac = 1 + ((r >> 24) % 100);
            if (op == 0) _swap(trader, true, 100e6 + (r >> 32) % 5_000e6);
            else if (op == 1) _swap(trader, false, 1_000e18 + (r >> 32) % 40_000e18);
            else if (op == 2) {
                uint256 amt = engine.balanceOf(h) * frac / 100;
                vm.prank(h); engine.transfer(h2, amt);
            } else if (op == 3) {
                usdc.mint(h, 20_000e6); tok.mint(h, 1_000_000e18);
                vm.startPrank(h);
                usdc.approve(address(opening), type(uint256).max); tok.approve(address(opening), type(uint256).max);
                opening.add(100e6 + (r >> 32) % 10_000e6, type(uint256).max, 1);
                vm.stopPrank();
            } else if (op == 4) {
                uint256 amt = engine.balanceOf(h) * frac / 100;
                if (amt != 0) { vm.prank(h); try engine.withdraw(amt, h, 0, 0) {} catch {} }
            } else if (op == 5) {
                _tryClaim(h, (r >> 40) % 2 == 0);
            } else {
                vm.warp(block.timestamp + 10 days);
            }
        }
        if ((seed >> 200) % 2 == 0) {
            if (block.timestamp < opening.unlocksAt()) vm.warp(opening.unlocksAt());
            _swap(trader, true, 1_000e6);
            vm.prank(team); opening.claimTeam();
            _swap(trader, false, 5_000e18);
        }
        vm.prank(bob); opening.claim();
        address[5] memory all = [alice, bob, carol, dave, team];
        for (uint256 k; k < 5; ++k) { _tryClaim(all[k], true); _tryClaim(all[k], false); }
        (,, uint256 t0, uint256 t1,,) = opening.rewards(team);
        assertEq(t0 + t1, 0, "team never credited");
        // Unallocated escrow: only rounding, unless originals were fully retired (then bonus is escrowed).
        emit log_named_uint("left0", _escrow(true));
        emit log_named_uint("left1", _escrow(false));
    }

    /// Escrow left after everyone claims should be dust when originals are retained throughout.
    function testFuzz_no_large_stranding_when_originals_retained(uint256 buy, uint256 sell, uint256 addAmt) public {
        buy = bound(buy, 1e6, 8_000e6); sell = bound(sell, 1e18, 60_000e18); addAmt = bound(addAmt, 1e6, 50_000e6);
        _openWith(30_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        vm.prank(carol); opening.add(addAmt, type(uint256).max, 1);
        _swap(trader, true, buy); _swap(trader, false, sell);
        uint256 cb = engine.balanceOf(carol) / 2;
        vm.prank(carol); engine.transfer(dave, cb);
        _swap(trader, true, buy);
        vm.warp(opening.unlocksAt()); _swap(trader, false, sell);
        vm.prank(bob); opening.claim();
        address[4] memory all = [alice, bob, carol, dave];
        for (uint256 k; k < 4; ++k) { _tryClaim(all[k], true); _tryClaim(all[k], false); }
        // community-share dust from claim rounding stays eligible forever, so a little bonus strands
        assertLe(_escrow(true), 20);
        assertLe(_escrow(false), 20);
    }
}

contract T4bReviewQuoteFirst is T4bReview {
    function quoteFirst() internal pure override returns (bool) { return true; }
}

contract T4bReviewTokenFirst is T4bReview {
    function quoteFirst() internal pure override returns (bool) { return false; }
}
