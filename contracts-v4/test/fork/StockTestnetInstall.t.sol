// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {StockInstallJourney} from "../stock/StockInstallJourney.sol";
interface IT19Multiplier { function uiMultiplier() external view returns(uint256); }

/// @notice Opt-in whole install against Robinhood's real v4 manager, pinned module, TSLA and tUSDG.
/// @dev No broadcasts. Only seed balances and staged issuer storage are fork fixtures.
contract StockTestnetInstallForkTest is StockInstallJourney {
    function setUp() public {
        string memory rpc = vm.envOr("T19_ROBINHOOD_FORK_URL",string(""));
        if (bytes(rpc).length == 0) { vm.skip(true,"T19_ROBINHOOD_FORK_URL unset"); return; }
        vm.createSelectFork(rpc);
        require(block.chainid == 46630,"wrong fork chain");
        // Reproducible calendar session cases; no warp inside the actual installer.
        vm.warp(1797865200);
        stock = 0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E;
        quote = 0x2A8C32E291BC90CEB8aE058B6A684be0312bb848;
        _install();
    }
    function _stage(uint256 effective) internal override {
        // Same issuer storage fixture as T17's F1_RealTokenMultiplierAutoSwitch regression.
        // The real token implementation performs the effective-time switch; no mockCall for status.
        uint256 next = IT19Multiplier(stock).uiMultiplier()*2;
        vm.store(stock,0x395525728d1d6f4af44d273368682dd92b28e7464d750ef3212d3cb7f5959d01,bytes32(next));
        vm.store(stock,0x395525728d1d6f4af44d273368682dd92b28e7464d750ef3212d3cb7f5959d02,bytes32(effective));
    }
    function test_fullInstallSessionsSplitAcknowledgmentAndExit() public { _journey(); }
}
