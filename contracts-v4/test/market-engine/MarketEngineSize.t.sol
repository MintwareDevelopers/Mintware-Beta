// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
contract MarketEngineSizeTest is Test {
    function test_engines_have_300_bytes_headroom() public view {
        assertLe(vm.getDeployedCode("MintwareMarketEngine.sol:MintwareMarketEngine").length, 24576 - 300);
        assertLe(vm.getDeployedCode("MintwareOwnedPoolMarketEngine.sol:MintwareOwnedPoolMarketEngine").length, 24576 - 300);
    }
}
