// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {OwnedPoolEngineFixture} from "./OwnedPoolEngine.t.sol";
import {MintwareRwaAppraisalHook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {MWGuardianPausable} from "../../src/lib/MWGuardianPausable.sol";

contract OwnedGovernanceTest is OwnedPoolEngineFixture {
    function propertyFirst() internal pure override returns (bool) { return true; }
    function test_hookAndOwnedEngineTwoStepAndNoRenounce() public {
        vm.expectRevert(MintwareRwaAppraisalHook.RenounceDisabled.selector); hook.renounceOwnership();
        vm.expectRevert(MWGuardianPausable.RenounceDisabled.selector); engine.renounceOwnership();
        hook.transferOwnership(alice);
        engine.transferOwnership(alice);
        assertEq(hook.owner(), address(this));
        assertEq(engine.owner(), address(this));
        vm.prank(bob); vm.expectRevert(); hook.acceptOwnership();
        vm.prank(bob); vm.expectRevert(); engine.acceptOwnership();
        vm.prank(alice); hook.acceptOwnership();
        vm.prank(alice); engine.acceptOwnership();
        assertEq(hook.owner(), alice);
        assertEq(engine.owner(), alice);
        vm.prank(alice); vm.expectRevert(MintwareRwaAppraisalHook.RenounceDisabled.selector); hook.renounceOwnership();
        vm.prank(alice); vm.expectRevert(MWGuardianPausable.RenounceDisabled.selector); engine.renounceOwnership();
    }
}
