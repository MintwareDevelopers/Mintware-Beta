// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture, StockFeed, Mark, Sessions } from "./StockFixtures.sol";
import { EngineTestToken } from "../market-engine/MarketEngineTestMocks.sol";

contract RobinhoodStockMarketMarkTest is StockFixture {
    function test_fullCalendarAndBothFeedsFitColdHookReadBudget() public {
        Sessions.Window[] memory base = _windows();
        Sessions.Window[] memory w = new Sessions.Window[](32);
        uint256 j;
        for (uint256 i; i < base.length; ++i) {
            if (i < 12) {
                uint32 mid = (base[i].start + base[i].end) / 2;
                w[j++] = Sessions.Window(base[i].start, mid, base[i].kind);
                w[j++] = Sessions.Window(mid, base[i].end, base[i].kind);
            } else {
                w[j++] = base[i];
            }
        }
        Sessions.Transition[] memory t = new Sessions.Transition[](32);
        for (uint64 i; i < 32; ++i) {
            t[i] = Sessions.Transition(uint64(MON - 100 days) + i * 1 days, 0);
        }
        Sessions full = new Sessions(address(this), w, t);
        for (uint64 i; i < 64; ++i) {
            full.addClosure(uint64(MON + 3 days) + 2 * i, uint64(MON + 3 days) + 2 * i + 1);
        }
        StockFeed q = new StockFeed();
        q.set(1e8, vm.getBlockTimestamp());
        StockFeed seq = new StockFeed();
        seq.set(0, vm.getBlockTimestamp());
        Mark.Config memory c = _config();
        c.fixedQuote = false;
        c.quoteFeed = address(q);
        c.sequencerFeed = address(seq);
        c.sequencerGracePeriod = 1 hours;
        Mark fullMark = new Mark(address(this), address(stock), address(quote), full, c);
        vm.cool(address(stock));
        vm.cool(address(feed));
        vm.cool(address(q));
        vm.cool(address(seq));
        vm.cool(address(full));
        vm.cool(address(fullMark));
        (uint256 price,) = fullMark.latestMark{ gas: 150_000 }();
        assertEq(price, 100e18);
    }

    function testFuzz_allOpenSessionsUseTightAge(uint8 choice, uint32 age_) public {
        uint256 hour = choice % 3 == 0 ? 2 : choice % 3 == 1 ? 10 : 15;
        vm.warp(MON + hour * 1 hours);
        feed.set(100e8, vm.getBlockTimestamp());
        Mark fresh = new Mark(address(this), address(stock), address(quote), calendar, _config());
        uint256 age = bound(age_, 0, 2 hours);
        vm.warp(vm.getBlockTimestamp() + age);
        if (age > 1 hours) {
            vm.expectRevert(Mark.StaleFeed.selector);
            fresh.latestMark();
        } else {
            (uint256 price,) = fresh.latestMark();
            assertEq(price, 100e18);
        }
    }

    function test_perTokenPriceNeverMultipliedAgain() public view {
        (uint256 price, uint64 at) = mark.latestMark();
        assertEq(price, 100e18);
        assertEq(at, vm.getBlockTimestamp());
        assertEq(uint8(mark.session()), uint8(Sessions.Session.Regular));
    }

    function test_optionalSelectorsAbsentAndMalformedDoNotRevert() public {
        EngineTestToken plain = new EngineTestToken("Plain", "P", 18);
        Mark.Config memory c = _config();
        c.requiredProbes = 0;
        Mark plainMark = new Mark(address(this), address(plain), address(quote), calendar, c);
        assertFalse(plainMark.corporateActionPending());
        (uint256 price,) = plainMark.latestMark();
        assertEq(price, 100e18);
        vm.mockCall(address(plain), abi.encodeWithSignature("oraclePaused()"), hex"01");
        vm.mockCall(address(plain), abi.encodeWithSignature("paused()"), new bytes(65_536));
        assertFalse(plainMark.corporateActionPending());
    }

    function test_mainnetAndTestnetPauseIndependently() public {
        stock.setPaused(true, false);
        assertTrue(mark.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.latestMark();
        stock.setPaused(false, true);
        assertTrue(mark.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.acknowledgeCorporateAction();
    }

    function test_stagedEffectiveAndReconciledMultiplier() public {
        stock.stage(4e18, vm.getBlockTimestamp() + 1 days + 1);
        assertFalse(mark.corporateActionPending());
        vm.warp(vm.getBlockTimestamp() + 1);
        assertTrue(mark.corporateActionPending());
        vm.expectRevert(Mark.CorporateActionPending.selector);
        mark.latestMark();
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertTrue(mark.corporateActionPending());
        stock.applyAction();
        assertTrue(mark.corporateActionPending());
        vm.warp(vm.getBlockTimestamp() + 1);
        feed.set(100e8, vm.getBlockTimestamp());
        mark.acknowledgeCorporateAction();
        assertFalse(mark.corporateActionPending());
        (uint256 price,) = mark.latestMark();
        assertEq(price, 100e18);
    }

    function test_weekendFreshnessAndReopen() public {
        vm.warp(MON + 5 days + 1 hours - 1);
        feed.set(100e8, vm.getBlockTimestamp());
        vm.warp(MON + 6 days + 23 hours);
        (uint256 price, uint64 at) = mark.latestMark();
        assertEq(price, 100e18);
        assertEq(at, MON + 5 days + 1 hours - 1);
        vm.warp(MON + 7 days + 1 hours);
        vm.expectRevert(Mark.StaleFeed.selector);
        mark.latestMark();
    }

    function test_closedAllowanceExpiresEvenDuringLongHoliday() public {
        uint256 start = vm.getBlockTimestamp() + 48 hours;
        calendar.addClosure(uint64(start), uint64(start + 5 days));
        vm.warp(start);
        feed.set(100e8, start);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        mark.latestMark();
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.expectRevert(Mark.StaleFeed.selector);
        mark.latestMark();
    }

    function test_24x7UsesTightAgeOnWeekends() public {
        Mark.Config memory c = _config();
        c.feed24x7 = true;
        Mark continuous = new Mark(address(this), address(stock), address(quote), calendar, c);
        vm.warp(MON + 6 days);
        feed.set(100e8, vm.getBlockTimestamp());
        continuous.latestMark();
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        feed.set(101e8, vm.getBlockTimestamp());
        continuous.latestMark();
        (uint256 price,) = continuous.latestMark();
        assertEq(price, 101e18);
        vm.warp(vm.getBlockTimestamp() + 1 hours + 1);
        vm.expectRevert(Mark.StaleFeed.selector);
        continuous.latestMark();
    }

    function test_zeroNegativeImplausibleAndInvalidRounds() public {
        int256[4] memory bad = [int256(0), -1, 1, 10001e8];
        for (uint256 i; i < bad.length; ++i) {
            feed.set(bad[i], vm.getBlockTimestamp());
            vm.expectRevert(Mark.InvalidFeed.selector);
            mark.latestMark();
            vm.expectRevert(Mark.InvalidFeed.selector);
            mark.acknowledgeCorporateAction();
        }
        feed.set(100e8, vm.getBlockTimestamp() + 1);
        vm.expectRevert(Mark.InvalidFeed.selector);
        mark.latestMark();
        feed.set(100e8, 0);
        vm.expectRevert(Mark.InvalidFeed.selector);
        mark.latestMark();
        feed.set(100e8, vm.getBlockTimestamp());
        feed.setRound(0, 0);
        vm.expectRevert(Mark.InvalidFeed.selector);
        mark.latestMark();
        feed.setRound(2, 1);
        vm.expectRevert(Mark.InvalidFeed.selector);
        mark.latestMark();
    }

    function test_quoteFeedRatioOldestTimeAndIndependentFreshness() public {
        StockFeed q = new StockFeed();
        q.set(1e8, vm.getBlockTimestamp() - 1);
        Mark.Config memory c = _config();
        c.fixedQuote = false;
        c.quoteFeed = address(q);
        Mark ratio = new Mark(address(this), address(stock), address(quote), calendar, c);
        (uint256 price, uint64 at) = ratio.latestMark();
        assertEq(price, 100e18);
        assertEq(at, vm.getBlockTimestamp() - 1);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        feed.set(100e8, vm.getBlockTimestamp());
        vm.expectRevert(Mark.StaleFeed.selector);
        ratio.latestMark();
        q.set(1.01e8, vm.getBlockTimestamp());
        ratio.latestMark();
        (price, at) = ratio.latestMark();
        assertEq(price, uint256(100e18) * 1e18 / 1.01e18);
        assertEq(at, vm.getBlockTimestamp());
        q.set(0.5e8, vm.getBlockTimestamp());
        vm.expectRevert(Mark.InvalidFeed.selector);
        ratio.latestMark();
    }

    function test_sequencerDownAndGraceAndMalformed() public {
        StockFeed seq = new StockFeed();
        seq.set(0, vm.getBlockTimestamp());
        Mark.Config memory c = _config();
        c.sequencerFeed = address(seq);
        c.sequencerGracePeriod = 1 hours;
        Mark l2 = new Mark(address(this), address(stock), address(quote), calendar, c);
        seq.set(1, vm.getBlockTimestamp());
        vm.expectRevert(Mark.SequencerUnavailable.selector);
        l2.latestMark();
        seq.set(0, vm.getBlockTimestamp());
        seq.setStarted(vm.getBlockTimestamp() - 1 hours);
        vm.expectRevert(Mark.SequencerUnavailable.selector);
        l2.latestMark();
        seq.setStarted(vm.getBlockTimestamp() - 1 hours - 1);
        l2.latestMark();
        seq.setStarted(0);
        vm.expectRevert(Mark.SequencerUnavailable.selector);
        l2.latestMark();
        seq.setStarted(vm.getBlockTimestamp() + 1);
        vm.expectRevert(Mark.SequencerUnavailable.selector);
        l2.latestMark();
        seq.setStarted(vm.getBlockTimestamp() - 2 hours);
        seq.setRound(0, 0);
        vm.expectRevert(Mark.SequencerUnavailable.selector);
        l2.latestMark();
    }

    function test_fixedQuoteIsExplicitAndConfigBounded() public {
        Mark.Config memory c = _config();
        c.fixedQuote = false;
        vm.expectRevert(Mark.InvalidConfiguration.selector);
        new Mark(address(this), address(stock), address(quote), calendar, c);
        c = _config();
        c.quoteFeed = address(feed);
        vm.expectRevert(Mark.InvalidConfiguration.selector);
        new Mark(address(this), address(stock), address(quote), calendar, c);
        c = _config();
        c.closedMaxAge = 8 days;
        vm.expectRevert(Mark.InvalidConfiguration.selector);
        new Mark(address(this), address(stock), address(quote), calendar, c);
        c = _config();
        feed.setDecimals(19);
        vm.expectRevert(Mark.InvalidConfiguration.selector);
        new Mark(address(this), address(stock), address(quote), calendar, c);
    }

    function test_directReadUsesLatestFeedWithoutChangingActionBaseline() public {
        uint64 baseline = mark.lastActionAcknowledgedAt();
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        feed.set(120e8, vm.getBlockTimestamp());
        (uint256 price, uint64 at) = mark.latestMark();
        assertEq(price, 120e18);
        assertEq(at, vm.getBlockTimestamp());
        // Ordinary reads and no-op acknowledgments cannot move the action baseline.
        mark.acknowledgeCorporateAction();
        assertEq(mark.lastActionAcknowledgedAt(), baseline);
        assertEq(mark.lastMultiplier(), 2e18);
        feed.set(95e8, vm.getBlockTimestamp());
        (price, at) = mark.latestMark();
        assertEq(price, 95e18);
        assertEq(at, vm.getBlockTimestamp());
    }

    function test_quoteValidityAndAbsoluteBoundsRemainRequired() public {
        StockFeed q = new StockFeed();
        q.set(1e8, vm.getBlockTimestamp());
        Mark.Config memory c = _config();
        c.fixedQuote = false;
        c.quoteFeed = address(q);
        Mark ratio = new Mark(address(this), address(stock), address(quote), calendar, c);
        int256[4] memory bad = [int256(0), -1, 0.89e8, 1.11e8];
        for (uint256 j; j < bad.length; ++j) {
            q.set(bad[j], vm.getBlockTimestamp());
            vm.expectRevert(Mark.InvalidFeed.selector);
            ratio.latestMark();
        }
        q.set(1e8, 0);
        vm.expectRevert(Mark.InvalidFeed.selector);
        ratio.latestMark();
        q.set(1e8, vm.getBlockTimestamp() + 1);
        vm.expectRevert(Mark.InvalidFeed.selector);
        ratio.latestMark();
        q.set(1e8, vm.getBlockTimestamp());
        q.setRound(0, 0);
        vm.expectRevert(Mark.InvalidFeed.selector);
        ratio.latestMark();
        q.setRound(2, 1);
        vm.expectRevert(Mark.InvalidFeed.selector);
        ratio.latestMark();
    }

    function testFuzz_pendingActionWindow(uint32 distance, bool past) public {
        uint256 offset = bound(distance, 0, 2 days);
        uint256 at = past ? vm.getBlockTimestamp() - offset : vm.getBlockTimestamp() + offset;
        stock.stage(4e18, at);
        assertEq(mark.corporateActionPending(), past || offset <= 1 days);
    }

    function testFuzz_closedFreshnessBoundary(uint32 age_) public {
        uint256 start = vm.getBlockTimestamp() + 48 hours;
        calendar.addClosure(uint64(start), uint64(start + 7 days));
        vm.warp(start);
        feed.set(100e8, start);
        uint256 age = bound(age_, 0, 6 days);
        vm.warp(vm.getBlockTimestamp() + age);
        if (age > 3 days) {
            vm.expectRevert(Mark.StaleFeed.selector);
            mark.latestMark();
        } else {
            (uint256 price,) = mark.latestMark();
            assertEq(price, 100e18);
        }
    }

    function testFuzz_feedDecimalsNormalize(uint8 decimals_) public {
        uint8 d = uint8(bound(decimals_, 0, 18));
        feed.setDecimals(d);
        feed.set(int256(100 * 10 ** d), vm.getBlockTimestamp());
        Mark normalized =
            new Mark(address(this), address(stock), address(quote), calendar, _config());
        (uint256 price,) = normalized.latestMark();
        assertEq(price, 100e18);
    }
}
