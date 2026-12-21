// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {DeployMarketOpening} from "../../script/DeployMarketOpening.s.sol";

/// @notice Installer configuration must reject absent or mismatched modules before install steps.
contract OpeningInstallerTest is Test {
    DeployMarketOpening script;

    function setUp() public {
        vm.chainId(84532);
        script = new DeployMarketOpening();
        vm.etch(script.MANAGER(), hex"00");
        vm.etch(script.USDC(), hex"00");
    }

    function test_rejectsUnsetModule() public {
        DeployMarketOpening.Install memory p;
        vm.expectRevert(bytes("lifecycle module hash"));
        script.install(p);
    }

    function test_rejectsWrongModuleRuntime() public {
        DeployMarketOpening.Install memory p;
        p.module = makeAddr("wrong module");
        vm.etch(p.module, hex"00");
        vm.expectRevert(bytes("lifecycle module hash"));
        script.install(p);
    }
}
