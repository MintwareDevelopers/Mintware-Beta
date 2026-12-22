// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { console2 } from "forge-std/Test.sol";
import { StockFixture, StockFeed, Mark, Sessions } from "./StockFixtures.sol";

/// Measurement (not a finding unless it fails): cold latestMark on the real testnet TSLA token, with
/// quote + sequencer feeds, inside the hook's 150k bounded read.
contract G3_RealTokenColdReadBudget is StockFixture {
    address constant TSLA = 0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E;

    function test_realTokenColdMarkFits150kWithHeadroom() public {
        string memory rpc = vm.envOr("ROBINHOOD_TESTNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        super.setUp();
        StockFeed q = new StockFeed();
        q.set(1e8, vm.getBlockTimestamp());
        StockFeed seq = new StockFeed();
        seq.set(0, vm.getBlockTimestamp());
        Mark.Config memory c = _config();
        c.fixedQuote = false;
        c.quoteFeed = address(q);
        c.sequencerFeed = address(seq);
        c.sequencerGracePeriod = 1 hours;
        c.requiredProbes = 30;
        Mark real = new Mark(address(this), TSLA, address(quote), calendar, c);
        vm.cool(TSLA);
        vm.cool(0x1dF3cA0fD30ED5eeb09eB01938f4E9c5196E6Ca5);
        vm.cool(0xBd14156E05c6AF28ad39aA53a2AB8eB9CDf657DA);
        vm.cool(address(feed));
        vm.cool(address(q));
        vm.cool(address(seq));
        vm.cool(address(calendar));
        vm.cool(address(real));
        uint256 g = gasleft();
        (uint256 price,) = real.latestMark{ gas: 150_000 }();
        uint256 used = g - gasleft();
        console2.log("cold latestMark gas", used);
        assertLt(used, 140_000, "at least 10k headroom below the hook read cap");
        assertEq(price, 100e18);
    }
}
