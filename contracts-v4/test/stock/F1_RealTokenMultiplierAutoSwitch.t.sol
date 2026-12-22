// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { StockFixture, Mark } from "./StockFixtures.sol";

interface IRH {
    function uiMultiplier() external view returns (uint256);
    function newUIMultiplier() external view returns (uint256);
}

/// Regression: real token auto-switching cannot clear the deposit guard. Opt-in fork.
contract F1_RealTokenMultiplierAutoSwitch is StockFixture {
    address constant TSLA = 0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E;
    bytes32 constant BASE = 0x395525728d1d6f4af44d273368682dd92b28e7464d750ef3212d3cb7f5959d00;
    bytes32 constant NEXT = 0x395525728d1d6f4af44d273368682dd92b28e7464d750ef3212d3cb7f5959d01;
    bytes32 constant AT = 0x395525728d1d6f4af44d273368682dd92b28e7464d750ef3212d3cb7f5959d02;

    function test_autoSwitchStaysPendingUntilSettledAcknowledgment() public {
        string memory rpc = vm.envOr("ROBINHOOD_TESTNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        super.setUp();
        Mark.Config memory c = _config();
        c.requiredProbes = 28; // Both networks must expose all multiplier selectors.
        Mark real = new Mark(address(this), TSLA, address(quote), calendar, c);
        bytes32 baseBefore = vm.load(TSLA, BASE);
        uint256 effective = vm.getBlockTimestamp() + 2 hours;
        vm.store(TSLA, NEXT, bytes32(IRH(TSLA).uiMultiplier() * 2)); // stage a 2:1 split
        vm.store(TSLA, AT, bytes32(effective));
        assertTrue(real.corporateActionPending(), "pending before effectiveAt");

        vm.warp(effective + 1);
        feed.set(100e8, vm.getBlockTimestamp()); // feed may still be pre-action
        assertEq(IRH(TSLA).uiMultiplier(), IRH(TSLA).newUIMultiplier());
        assertEq(vm.load(TSLA, BASE), baseBefore);
        assertTrue(real.corporateActionPending(), "auto-switch keeps action pending");
        vm.expectRevert(Mark.CorporateActionPending.selector);
        real.acknowledgeCorporateAction();
        vm.warp(effective + c.corporateActionPostWindow + 1);
        feed.set(100e8, vm.getBlockTimestamp());
        real.acknowledgeCorporateAction();
        assertFalse(real.corporateActionPending());
    }
}
