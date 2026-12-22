// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture, StockFeed, Mark } from "../stock/StockFixtures.sol";

/// Cold stock status reads on the real testnet TSLA token, each below the hook's 150k cap.
/// Opt in with T18_ROBINHOOD_FORK_URL; never broadcasts.
contract J0_ColdStatusReadsMeasure is StockFixture {
    address constant TSLA = 0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E;

    function setUp() public override {
        string memory url = vm.envOr("T18_ROBINHOOD_FORK_URL", string(""));
        if (bytes(url).length == 0) vm.skip(true, "T18_ROBINHOOD_FORK_URL unset");
        vm.createSelectFork(url);
        super.setUp();
    }

    function _cool(Mark real, StockFeed q, StockFeed seq) internal {
        vm.cool(TSLA);
        vm.cool(0x1dF3cA0fD30ED5eeb09eB01938f4E9c5196E6Ca5);
        vm.cool(0xBd14156E05c6AF28ad39aA53a2AB8eB9CDf657DA);
        vm.cool(address(feed));
        vm.cool(address(q));
        vm.cool(address(seq));
        vm.cool(address(calendar));
        vm.cool(address(real));
    }

    function test_coldStatusReadsStayUnder150k() public {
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
        _cool(real, q, seq);
        uint256 g = gasleft();
        real.swapPauseUntil{ gas: 150_000 }();
        assertLt(g - gasleft(), 150_000, "cold swapPauseUntil");
        _cool(real, q, seq);
        g = gasleft();
        real.issuerPaused{ gas: 150_000 }();
        assertLt(g - gasleft(), 150_000, "cold issuerPaused");
        _cool(real, q, seq);
        g = gasleft();
        real.corporateActionPending{ gas: 150_000 }();
        assertLt(g - gasleft(), 150_000, "cold deposit status");
        _cool(real, q, seq);
        g = gasleft();
        real.session{ gas: 150_000 }();
        assertLt(g - gasleft(), 150_000, "cold session");
    }
}
