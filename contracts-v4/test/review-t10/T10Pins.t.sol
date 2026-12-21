// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MintwareMarketRecoveryModule} from "../../src/vaults/MintwareMarketRecoveryModule.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";

contract T10Pins is Test {
    function test_module_runtime_hash_matches_pins_and_creation_hex() public {
        address m = address(new MintwareMarketLifecycleModule());
        assertEq(m.codehash, 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1, "pin");
        address recovery = MintwareMarketLifecycleModule(m).recoveryModule();
        assertEq(recovery.codehash, keccak256(type(MintwareMarketRecoveryModule).runtimeCode), "recovery pin");
        vm.expectRevert(MintwareMarketRecoveryModule.DelegateCallOnly.selector);
        MintwareMarketRecoveryModule(recovery).quantityExit(1, 1, address(this));
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        MintwareMarketLifecycleModule(m).quantityExit(1, 1, address(this));
        bytes memory hexCode = vm.parseBytes(vm.trim(vm.readFile("contracts-v4/script/data/MintwareMarketLifecycleModuleV2.creation.hex")));
        address d;
        assembly ("memory-safe") { d := create(0, add(hexCode, 32), mload(hexCode)) }
        assertEq(d.codehash, m.codehash, "creation hex deploys the pinned runtime");
        assertEq(MintwareMarketLifecycleModule(d).recoveryModule().codehash, recovery.codehash,
            "creation hex also creates the correct recovery helper");
    }
    function test_substituted_recovery_helper_is_rejected() public {
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        vm.store(address(module), bytes32(0), bytes32(uint256(uint160(address(this)))));
        vm.expectRevert(MintwareMarketLifecycleModule.InvalidConfiguration.selector);
        module.recoveryModule();
    }
}
