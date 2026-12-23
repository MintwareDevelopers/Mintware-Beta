// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {MintwareMarketSessions as Sessions} from "../src/vaults/MintwareMarketSessions.sol";
import {RobinhoodStockMarketMark as StockMark} from "../src/vaults/RobinhoodStockMarketMark.sol";
import {IAggregatorV3MarketFeed} from "../src/vaults/ChainlinkUsdRatioMarketMark.sol";
import {StockTestnetCalendar} from "./lib/StockTestnetCalendar.sol";

/// @notice READ-ONLY Robinhood mainnet deploy: a session calendar and a stock mark that read the real
/// Chainlink stock feed and the real stock token. No pool, hook, engine or token transfer. Holds no value.
/// The calendar reuses the T19 reference schedule (through 2027).
contract DeployStockMarkMainnet is Script {
    uint256 internal constant CHAIN = 4663;
    // Real Robinhood mainnet USDG (Paxos), verified in .claude/rules/deployments.md.
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    function run() external returns (Sessions calendar, StockMark mark) {
        require(block.chainid == CHAIN, "Robinhood mainnet only");
        address owner = vm.envAddress("STOCK_MARKET_OWNER");
        address stock = vm.envAddress("STOCK_ASSET");
        address feed = vm.envAddress("STOCK_FEED");
        require(IERC20Metadata(stock).decimals() == 18 && IERC20Metadata(USDG).decimals() == 6, "decimals");
        require(IAggregatorV3MarketFeed(feed).decimals() == 8, "feed decimals");
        (, int256 answer,, uint256 updatedAt,) = IAggregatorV3MarketFeed(feed).latestRoundData();
        require(answer > 0 && updatedAt > 0, "feed has no answer");

        // A closure needs 48h notice (Sessions.DELAY). Closer ones are skipped: during them the mark
        // treats the feed as open-session and refuses a stale price, which is the safe direction.
        Sessions.Closure[] memory holidays = StockTestnetCalendar.closures();

        StockMark.Config memory c;
        c.stockFeed = feed;
        c.fixedQuote = true; // USDG valued at exactly $1; no USDG feed is wired.
        // Chainlink Robinhood feeds: 24h heartbeat + 0.5% deviation. Observed gaps reach ~2h in session.
        c.maxAge = 26 hours;
        c.closedMaxAge = 4 days; // covers a weekend next to a holiday
        c.corporateActionWindow = 1 days;
        c.corporateActionPostWindow = 1 days;
        c.corporateActionSettleDelay = 1 hours;
        c.requiredProbes = 31; // oraclePaused, paused, uiMultiplier, newUIMultiplier, effectiveAt
        c.minStockUsdWad = 0.01e18;
        c.maxStockUsdWad = 1_000_000e18;
        c.minQuoteUsdWad = 1e18;
        c.maxQuoteUsdWad = 1e18;
        console2.log("mark_config_hash", vm.toString(keccak256(abi.encode(c))));

        vm.startBroadcast(owner);
        calendar = new Sessions(owner, StockTestnetCalendar.windows(), StockTestnetCalendar.transitions());
        uint256 added;
        for (uint256 i; i < holidays.length; ++i) {
            if (holidays[i].start < block.timestamp + calendar.DELAY()) {
                if (holidays[i].end > block.timestamp) console2.log("closure_skipped_short_notice", holidays[i].start);
                continue;
            }
            calendar.addClosure(holidays[i].start, holidays[i].end);
            ++added;
        }
        mark = new StockMark(owner, stock, USDG, calendar, c);
        vm.stopBroadcast();

        (uint256 price, uint64 at) = mark.latestMark();
        require(price > 0 && at == updatedAt, "mark readback");
        console2.log("closures_added", added);
        console2.log("calendar", address(calendar));
        console2.log("mark", address(mark));
        console2.log("mark_price_wad", price);
        console2.log("LAUNCH_OK");
    }
}
