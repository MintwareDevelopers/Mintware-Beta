// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { Test } from "forge-std/Test.sol";
import { MintwareMarketSessions as Sessions } from "../../src/vaults/MintwareMarketSessions.sol";
import { RobinhoodStockMarketMark as Mark } from "../../src/vaults/RobinhoodStockMarketMark.sol";
import { EngineTestToken } from "../market-engine/MarketEngineTestMocks.sol";

contract StockToken is EngineTestToken {
    uint256 private baseMultiplier = 2e18;
    uint256 public newUIMultiplier = 2e18;
    uint256 public effectiveAt;
    bool public oraclePaused;
    bool public paused;
    constructor() EngineTestToken("Stock", "STOCK", 18) { }

    function stage(uint256 next, uint256 at) external {
        newUIMultiplier = next;
        effectiveAt = at;
    }

    function uiMultiplier() external view returns (uint256) {
        return effectiveAt != 0 && block.timestamp > effectiveAt ? newUIMultiplier : baseMultiplier;
    }

    function applyAction() external {
        baseMultiplier = newUIMultiplier;
    }

    function setPaused(bool mainnet, bool testnet) external {
        oraclePaused = mainnet;
        paused = testnet;
    }
}

contract StockFeed {
    uint8 public decimals = 8;
    int256 public answer = 100e8;
    uint256 public at;
    uint256 public started;
    uint80 public round = 1;
    uint80 public answered = 1;

    constructor() {
        at = block.timestamp;
        started = block.timestamp - 2 hours;
    }

    function set(int256 a, uint256 t) external {
        answer = a;
        at = t;
    }

    function setStarted(uint256 t) external {
        started = t;
    }

    function setRound(uint80 r, uint80 a) external {
        round = r;
        answered = a;
    }

    function setDecimals(uint8 d) external {
        decimals = d;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (round, answer, started, at, answered);
    }
}

abstract contract StockFixture is Test {
    uint256 internal constant MON = 1797811200; // 2026-12-21 00:00 UTC
    uint256 internal constant SPRING = 1772928000 + 7 hours;
    uint256 internal constant FALL = 1793491200 + 6 hours;
    Sessions internal calendar;
    StockToken internal stock;
    EngineTestToken internal quote;
    StockFeed internal feed;
    Mark internal mark;

    function _windows() internal pure returns (Sessions.Window[] memory w) {
        w = new Sessions.Window[](20);
        for (uint32 d; d < 5; ++d) {
            uint32 base = d * 1 days;
            w[4 * d] = Sessions.Window(base + 1 hours, base + 9 hours, Sessions.Session.Overnight);
            w[4 * d + 1] = Sessions.Window(
                base + 9 hours, base + 14 hours + 30 minutes, Sessions.Session.Extended
            );
            w[4 * d + 2] = Sessions.Window(
                base + 14 hours + 30 minutes, base + 21 hours, Sessions.Session.Regular
            );
            w[4 * d + 3] =
                Sessions.Window(base + 21 hours, base + 25 hours, Sessions.Session.Extended);
        }
    }

    function _transitions() internal pure returns (Sessions.Transition[] memory t) {
        t = new Sessions.Transition[](2);
        t[0] = Sessions.Transition(uint64(SPRING), 3600);
        t[1] = Sessions.Transition(uint64(FALL), 0);
    }

    function _config() internal view returns (Mark.Config memory c) {
        c.stockFeed = address(feed);
        c.fixedQuote = true;
        c.maxAge = 1 hours;
        c.closedMaxAge = 3 days;
        c.quoteMaxAge = 1 hours;
        c.corporateActionWindow = 1 days;
        c.corporateActionPostWindow = 1 days;
        c.corporateActionSettleDelay = 1 hours;
        c.requiredProbes = 31;
        c.minStockUsdWad = 0.1e18;
        c.maxStockUsdWad = 10000e18;
        c.minQuoteUsdWad = 0.9e18;
        c.maxQuoteUsdWad = 1.1e18;
    }

    function setUp() public virtual {
        vm.warp(MON + 15 hours);
        calendar = new Sessions(address(this), _windows(), _transitions());
        stock = new StockToken();
        quote = new EngineTestToken("USDG", "USDG", 18);
        feed = new StockFeed();
        mark = new Mark(address(this), address(stock), address(quote), calendar, _config());
    }
}
