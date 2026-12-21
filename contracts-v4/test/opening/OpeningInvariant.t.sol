// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {OpeningFixture} from "./MarketOpening.t.sol";
import {MintwareMarketOpening} from "../../src/opening/MintwareMarketOpening.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";

abstract contract OpeningInvariantHandler is OpeningFixture {
    uint256 private constant Q128 = 1 << 128;
    address[4] public actors;
    uint256[4] public committed;
    uint256[4] public refunds;
    uint256[4] public original;
    uint256[4] public retained;
    bool[4] public claimed;
    uint256[4] public earned0;
    uint256[4] public earned1;
    uint256[4] public paid0;
    uint256[4] public paid1;
    uint256 private lastFee0;
    uint256 private lastFee1;
    uint256 private lastBonus0;
    uint256 private lastBonus1;
    uint256 private shareDust;
    uint256 public pairs;
    uint256 public feeClaims;
    uint256 public trades;
    uint256 public transfers;
    uint256 public adds;
    uint256 public exits;
    uint256 public lockChecks;
    uint256 public refundClaims;
    bool public opened;

    function setUp() public override {
        super.setUp(); _commit(); _setEngine();
        actors = [alice, bob, carol, trader];
        pair(0, 40_000e6); pair(1, 40_000e6); pair(2, 40_000e6);
    }

    function pair(uint256 whoSeed, uint256 amountSeed) public {
        if (block.timestamp >= closesAt || opened) return;
        uint256 i = whoSeed % 3;
        uint256 room = WALLET_CAP - committed[i];
        if (room == 0) return;
        uint256 amount = bound(amountSeed, 1, room);
        _pair(actors[i], amount); committed[i] += amount; pairs++;
    }

    function finish(bool stuck) public {
        if (opening.phase() == MintwareMarketOpening.Phase.Opened || opening.phase() == MintwareMarketOpening.Phase.Missed) return;
        if (stuck) {
            // No close transaction succeeds before the grace deadline. Permissionless abandon is the exit.
            vm.warp(uint256(closesAt) + 14 days);
            vm.prank(trader); opening.abandon();
        } else {
            vm.warp(closesAt); opening.close();
            while (opening.phase() == MintwareMarketOpening.Phase.Pairing) opening.close();
            opened = true;
            uint256 allocated;
            for (uint256 i; i < 3; ++i) {
                original[i] = Math.mulDiv(opening.communityShares(), opening.filled(actors[i]), opening.totalFilled());
                retained[i] = original[i]; allocated += original[i];
            }
            shareDust = opening.communityShares() - allocated;
        }
    }

    function claim(uint256 seed, bool refundOnly) public {
        uint256 i = seed % 3;
        if (!opened && opening.phase() != MintwareMarketOpening.Phase.Missed) return;
        _syncFees();
        if (refundOnly && opening.refunded(actors[i])) return;
        if (!refundOnly && opening.settled(actors[i])) return;
        uint256 expected = opening.phase() == MintwareMarketOpening.Phase.Missed
            ? committed[i] : committed[i] - opening.filled(actors[i]);
        if (refundOnly && expected == 0) return;
        uint256 before = usdc.balanceOf(actors[i]);
        vm.prank(actors[i]);
        if (refundOnly) opening.claimRefund(); else opening.claim();
        uint256 delivered = usdc.balanceOf(actors[i]) - before;
        assertEq(delivered, opening.refunded(actors[i]) && refunds[i] == 0 ? expected : 0);
        refunds[i] += delivered;
        if (!refundOnly && opened) claimed[i] = true;
        refundClaims++;
    }

    function trade(uint256 seed, bool buy) public {
        if (!opened) return;
        _syncFees();
        _swap(trader, buy, buy ? bound(seed, 1e6, 100e6) : bound(seed, 1e18, 1000e18));
        trades++;
    }

    function add(uint256 seed) public {
        if (!opened) return;
        _syncFees();
        uint256 amount = bound(seed, 1e6, 100e6);
        vm.prank(trader); opening.add(amount, type(uint256).max, 1);
        adds++;
    }

    function roundTripAdd(uint256 seed) public {
        if (!opened) return;
        _syncFees();
        uint256 amount = bound(seed, 1e6, 100e6);
        uint256 beforeQ = usdc.balanceOf(trader); uint256 beforeT = tok.balanceOf(trader);
        uint160 spot = _spot();
        vm.prank(trader);
        (uint256 tokenIn, uint256 shares) = opening.add(amount, type(uint256).max, 1);
        vm.prank(trader); (uint256 burned,,) = engine.withdraw(shares, trader, 0, 0);
        assertEq(burned, shares); assertEq(_spot(), spot);
        retained[3] -= Math.min(retained[3], burned);
        uint256 outQ = usdc.balanceOf(trader) + amount - beforeQ;
        uint256 outT = tok.balanceOf(trader) + tokenIn - beforeT;
        assertLe(outQ + MWV4PositionMath.quoteValue(outT, spot, quoteFirst()),
            amount + MWV4PositionMath.quoteValue(tokenIn, spot, quoteFirst()), "opening add must not gain at spot");
    }

    function transferShares(uint256 fromSeed, uint256 toSeed, uint256 seed) public {
        if (!opened) return;
        _syncFees();
        uint256 from = fromSeed % 4; uint256 to = toSeed % 4;
        uint256 amount = bound(seed, 0, engine.balanceOf(actors[from]));
        vm.prank(actors[from]); engine.transfer(actors[to], amount);
        if (from != to && claimed[from]) retained[from] -= Math.min(retained[from], amount);
        transfers++;
    }

    function withdraw(uint256 whoSeed, uint256 seed) public {
        if (!opened) return;
        _syncFees();
        uint256 i = whoSeed % 4; uint256 bal = engine.balanceOf(actors[i]);
        // Sub-quote-unit shares can have zero realizable LP liquidity; exercise payable exits.
        if (bal < 1e12) return;
        uint256 amount = bound(seed, 1e12, bal);
        vm.prank(actors[i]); (uint256 burned,,) = engine.withdraw(amount, actors[i], 0, 0);
        assertEq(burned, amount);
        if (claimed[i]) retained[i] -= Math.min(retained[i], burned);
        exits++;
    }

    function teamClaim(bool unlock) public {
        if (!opened || opening.teamSettled()) return;
        _syncFees();
        if (unlock) vm.warp(opening.unlocksAt());
        if (block.timestamp < opening.unlocksAt()) {
            vm.prank(team); vm.expectRevert(MintwareMarketOpening.StillLocked.selector); opening.claimTeam();
            assertEq(engine.balanceOf(team), 0); lockChecks++;
        } else {
            vm.prank(team); opening.claimTeam();
            assertEq(engine.balanceOf(team), opening.teamShares());
        }
    }

    function fees(uint256 seed, bool firstToken) public {
        if (!opened) return;
        _syncFees();
        uint256 i = seed % 4;
        // Escrowed original rewards become claimable only when claim() delivers those shares.
        uint256 escrowed = claimed[i] ? 0 : original[i] * (firstToken
            ? lastFee0 + lastBonus0 : lastFee1 + lastBonus1);
        uint256 expected = firstToken ? (earned0[i] - escrowed) / Q128 - paid0[i]
            : (earned1[i] - escrowed) / Q128 - paid1[i];
        vm.prank(actors[i]);
        if (expected == 0) {
            vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector);
            opening.claimTradingFees(firstToken);
        } else {
            uint256 got = opening.claimTradingFees(firstToken);
            assertEq(got, expected, "fees must follow held shares and retained original bonus units");
            if (firstToken) paid0[i] += got; else paid1[i] += got;
            feeClaims++;
        }
    }

    function _syncFees() private {
        if (!opened) return;
        engine.harvest();
        uint256 f0 = opening.feeIndex0(); uint256 f1 = opening.feeIndex1();
        uint256 b0 = opening.bonusIndex0(); uint256 b1 = opening.bonusIndex1();
        for (uint256 i; i < 4; ++i) {
            uint256 shares = engine.balanceOf(actors[i]) + (claimed[i] ? 0 : original[i]);
            earned0[i] += shares * (f0 - lastFee0) + retained[i] * (b0 - lastBonus0);
            earned1[i] += shares * (f1 - lastFee1) + retained[i] * (b1 - lastBonus1);
        }
        lastFee0 = f0; lastFee1 = f1; lastBonus0 = b0; lastBonus1 = b1;
    }

    function check() external view {
        uint256 sumFill; uint256 sumPaid; uint256 retainedTotal = shareDust;
        for (uint256 i; i < 3; ++i) {
            assertEq(opening.paid(actors[i]), committed[i]);
            uint256 fill = opened ? opening.filled(actors[i]) : 0;
            sumFill += fill; sumPaid += committed[i];
            if (opened || opening.phase() == MintwareMarketOpening.Phase.Missed) {
                assertLe(refunds[i], committed[i] - fill);
                if (opening.refunded(actors[i])) assertEq(refunds[i] + fill, committed[i]);
            }
        }
        assertLe(sumFill, opening.cap());
        assertEq(sumPaid, opening.total());
        if (!opened) {
            uint256 remaining = sumPaid - refunds[0] - refunds[1] - refunds[2];
            assertEq(usdc.balanceOf(address(opening)), remaining);
            return;
        }
        assertEq(sumFill, opening.totalFilled());
        for (uint256 i; i < 4; ++i) {
            (uint256 actual,,) = opening.initialPositions(actors[i]);
            assertEq(actual, claimed[i] ? retained[i] : 0, "later adds/returned shares cannot restore eligibility");
            retainedTotal += retained[i];
        }
        assertEq(opening.initialSharesRemaining(), retainedTotal);
        if (block.timestamp < opening.unlocksAt()) {
            assertFalse(opening.teamSettled()); assertEq(engine.balanceOf(team), 0);
            assertGe(engine.balanceOf(address(opening)), opening.teamShares());
        }
    }

    function witnessOpened() external {
        finish(false); teamClaim(false);
        trade(20e6, true); trade(200e18, false);
        claim(0, false); claim(1, false); // Carol remains unclaimed while earning fees.
        transferShares(0, 3, engine.balanceOf(alice) / 2);
        transferShares(3, 0, engine.balanceOf(trader)); // Returned shares do not restore bonus units.
        add(10e6); roundTripAdd(10e6); trade(10e6, true);
        fees(0, true); fees(0, false); fees(3, true); fees(3, false);
        assertGt(opening.bonusIndex0(), 0); assertGt(opening.bonusIndex1(), 0);
        withdraw(1, engine.balanceOf(bob) / 3);
    }
}

contract OpeningQuoteFirstHandler is OpeningInvariantHandler {
    function quoteFirst() internal pure override returns (bool) { return true; }
}
contract OpeningTokenFirstHandler is OpeningInvariantHandler {
    function quoteFirst() internal pure override returns (bool) { return false; }
}

abstract contract OpeningInvariantBase is StdInvariant, Test {
    OpeningInvariantHandler internal handler;
    function first() internal pure virtual returns (bool);
    function setUp() public {
        handler = first() ? OpeningInvariantHandler(new OpeningQuoteFirstHandler()) : new OpeningTokenFirstHandler();
        handler.setUp(); handler.witnessOpened();
        bytes4[] memory sels = new bytes4[](8);
        sels[0] = handler.claim.selector; sels[1] = handler.trade.selector; sels[2] = handler.add.selector;
        sels[3] = handler.transferShares.selector; sels[4] = handler.withdraw.selector;
        sels[5] = handler.fees.selector; sels[6] = handler.teamClaim.selector;
        sels[7] = handler.roundTripAdd.selector;
        targetContract(address(handler)); targetSelector(FuzzSelector(address(handler), sels));
    }
    function invariant_escrow_lock_and_retained_original_fees() public view virtual { handler.check(); }
    function testFuzz_add_round_trip_does_not_gain(uint256 seed) public {
        handler.roundTripAdd(seed); handler.check();
    }
    function test_unclaimed_originals_survive_received_share_transfer_and_burn() public {
        // Carol's original position is still in escrow; received shares cannot consume it.
        handler.transferShares(0, 2, 100e18);
        handler.withdraw(2, 10e18);
        handler.fees(2, true); handler.fees(2, false);
        handler.transferShares(2, 3, 10e18);
        handler.check();
        handler.claim(2, false);
        handler.check();
    }
    function test_add_round_trip_atomic_quote_regression() public {
        handler.roundTripAdd(1461501637330902918203684832716283019655932542965);
    }
    function afterInvariant() public {
        handler.claim(2, false); handler.fees(2, true); handler.fees(2, false); handler.check();
        assertGt(handler.trades(), 0); assertGt(handler.transfers(), 0); assertGt(handler.adds(), 0);
        assertGt(handler.exits(), 0); assertGt(handler.feeClaims(), 0); assertGt(handler.lockChecks(), 0);
    }
}
contract OpeningQuoteFirstInvariantTest is OpeningInvariantBase {
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_escrow_lock_and_retained_original_fees() public view override { super.invariant_escrow_lock_and_retained_original_fees(); }
    function first() internal pure override returns (bool) { return true; }
}
contract OpeningTokenFirstInvariantTest is OpeningInvariantBase {
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_escrow_lock_and_retained_original_fees() public view override { super.invariant_escrow_lock_and_retained_original_fees(); }
    function first() internal pure override returns (bool) { return false; }
}

/// Separate lifecycle campaign keeps commit/close/abandon reachable instead of starting already open.
contract OpeningEscrowInvariantTest is StdInvariant, Test {
    OpeningInvariantHandler internal handler;
    function setUp() public {
        handler = new OpeningQuoteFirstHandler(); handler.setUp();
        bytes4[] memory sels = new bytes4[](3);
        sels[0] = handler.pair.selector; sels[1] = handler.finish.selector; sels[2] = handler.claim.selector;
        targetContract(address(handler)); targetSelector(FuzzSelector(address(handler), sels));
    }
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_escrow_conservation() public view { handler.check(); }
    function afterInvariant() public {
        handler.finish(true);
        for (uint256 i; i < 3; ++i) handler.claim(i, true);
        handler.check(); assertGt(handler.refundClaims(), 0);
    }
    function testFuzz_stuck_opening_refunds_all_backers(uint256 a, uint256 b, uint256 c) public {
        handler.pair(0, a); handler.pair(1, b); handler.pair(2, c);
        handler.finish(true);
        for (uint256 i; i < 3; ++i) handler.claim(i, true);
        handler.check();
    }
}
