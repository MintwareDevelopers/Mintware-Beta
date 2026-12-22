// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture, StockFeed, Mark } from "./StockFixtures.sol";

/// Regression: independent USDG heartbeats keep a quiet stock mark available.
contract F3_QuoteTickBlocksWhileStockQuiet is StockFixture {
    function test_weekendQuoteHeartbeatKeepsMarkAvailable() public {
        StockFeed q = new StockFeed();
        Mark.Config memory c = _config();
        c.fixedQuote = false;
        c.quoteFeed = address(q);
        c.quoteMaxAge = 25 hours;

        vm.warp(MON + 4 days + 20 hours); // Friday, Regular
        feed.set(100e8, vm.getBlockTimestamp());
        q.set(1e8, vm.getBlockTimestamp());
        Mark ratio = new Mark(address(this), address(stock), address(quote), calendar, c);

        vm.warp(MON + 5 days + 12 hours); // Saturday, Closed; stock answer 16h old (< 3d)
        q.set(0.9999e8, vm.getBlockTimestamp()); // 1 bp USDG heartbeat move
        (uint256 price,) = ratio.latestMark();
        assertEq(price, uint256(100e18) * 1e18 / 0.9999e18);
    }
}
