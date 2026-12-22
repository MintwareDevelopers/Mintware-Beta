// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MintwareTestStockFeed as Feed} from "../../script/fixtures/MintwareTestStockFeed.sol";
import {StockTestnetCalendar} from "../../script/lib/StockTestnetCalendar.sol";
import {MintwareMarketSessions as Sessions} from "../../src/vaults/MintwareMarketSessions.sol";
import {InstallStockTestnet} from "../../script/InstallStockTestnet.s.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";

contract StockTestnetToolingTest is Test {
    function setUp() public { vm.chainId(46630); vm.warp(1797865200); }
    function test_feedOwnerRoundHistoryAndHandover() public {
        Feed f = new Feed(address(this), 400e8);
        address next = makeAddr("feed owner");
        vm.prank(next);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, next));
        f.pushPrice(401e8);
        f.transferOwnership(next);
        vm.prank(next); f.acceptOwnership();
        vm.warp(block.timestamp + 7);
        vm.prank(next); f.pushPrice(401e8);
        (uint80 id,int256 answer,uint256 start,uint256 at,uint80 answered) = f.latestRoundData();
        assertEq(id, 2); assertEq(answer, 401e8); assertEq(start, at); assertEq(at, block.timestamp); assertEq(answered, id);
        (,answer,,,) = f.getRoundData(1); assertEq(answer,400e8);
        vm.expectRevert(Feed.NoDataPresent.selector); f.getRoundData(0);
        vm.expectRevert(Feed.RenounceDisabled.selector); f.renounceOwnership();
    }
    function test_invalidFeedPricesAndChains() public {
        for (uint256 i; i < 3; ++i) {
            vm.chainId(i == 0 ? 46630 : i == 1 ? 31337 : 84532);
            Feed f = new Feed(address(this), 1);
            vm.expectRevert(Feed.InvalidAnswer.selector); f.pushPrice(0);
            vm.expectRevert(Feed.InvalidAnswer.selector); f.pushPrice(-1);
            vm.chainId(1);
            vm.expectRevert(Feed.TestChainOnly.selector); f.pushPrice(1);
            vm.expectRevert(Feed.TestChainOnly.selector); new Feed(address(this), 1);
        }
    }
    function testFuzz_feedPreservesPositiveAnswers(uint128 answer, uint32 elapsed) public {
        answer = uint128(bound(answer, 1, type(uint128).max));
        Feed f = new Feed(address(this), 1);
        vm.warp(block.timestamp + elapsed);
        f.pushPrice(int256(uint256(answer)));
        (uint80 id,int256 got,,uint256 at,uint80 answered) = f.latestRoundData();
        assertEq(got, int256(uint256(answer))); assertEq(at, block.timestamp); assertEq(id, 2); assertEq(answered, id);
    }
    function test_calendarHolidaysEarlyClosesAndDST() public {
        vm.warp(1764547200); // 2025-12-01, so all entries can be installed with notice
        Sessions c = new Sessions(address(this), StockTestnetCalendar.windows(), StockTestnetCalendar.transitions());
        Sessions.Closure[] memory h = StockTestnetCalendar.closures();
        assertEq(h.length,23);
        for (uint256 i; i < h.length; ++i) {
            c.addClosure(h[i].start,h[i].end);
            assertEq(uint8(c.sessionAt(h[i].start)),3);
            assertEq(uint8(c.sessionAt(h[i].end-1)),3);
        }
        assertEq(uint8(c.sessionAt(1798135199)),0); // Dec 24 2026 12:59:59 ET
        assertEq(uint8(c.sessionAt(1798135200)),3); // Dec 24 13:00 ET
        // Monday 09:30 ET immediately after each spring/fall transition, both years.
        uint256[4] memory opens = [uint256(1773063000),1793629800,1805117400,1825684200];
        for (uint256 i; i < opens.length; ++i) {
            assertEq(uint8(c.sessionAt(opens[i]-1)),1);
            assertEq(uint8(c.sessionAt(opens[i])),0);
        }
        assertEq(uint8(c.sessionAt(1830267000)),0); // Dec 31 2027 is NOT an observed New Year holiday
    }
    function testFuzz_initialPoolPriceMatchesMark(uint64 priceCents, uint8 decimals_, bool quoteFirst) public {
        uint256 price = bound(priceCents, 1, 100_000_000) * 1e16;
        uint8 dq = uint8(bound(decimals_, 0, 18));
        InstallStockTestnet script = InstallStockTestnet(deployCode("InstallStockTestnet.s.sol:InstallStockTestnet"));
        uint160 sqrt = script.initialSqrtPrice(price, 18, dq, quoteFirst);
        uint256 value = MWV4PositionMath.quoteValue(1e18, sqrt, quoteFirst);
        uint256 expected = price / (10 ** (18-dq));
        // Q128 sqrt precision is within 1e-8 relative error across supported decimal/price extremes.
        assertApproxEqAbs(value, expected, expected / 1e8 + 2);
    }
}
