// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
contract MarketEngineSizeTest is Test {
    function test_engine_variants_fit_EIP170() public view {
        // Reserve at least 1,500 bytes in each engine for audit fixes.
        assertLe(vm.getDeployedCode("MintwareMarketEngine.sol:MintwareMarketEngine").length, 24576 - 1500);
        assertLe(vm.getDeployedCode("MintwareOwnedPoolMarketEngine.sol:MintwareOwnedPoolMarketEngine").length, 24576 - 1500);
        assertLe(vm.getDeployedCode("MintwareOpeningMarketEngine.sol:MintwareOpeningMarketEngine").length, 24576 - 1500);
        assertLe(vm.getDeployedCode("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule").length, 24576);
        assertLe(vm.getDeployedCode("MintwareMarketRecoveryModule.sol:MintwareMarketRecoveryModule").length, 24576);
    }
}
