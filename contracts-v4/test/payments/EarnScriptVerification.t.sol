// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {EarnDeploymentConfig} from "../../script/DeployEarnSepolia.s.sol";
import {VerifyEarnSepolia} from "../../script/VerifyEarnSepolia.s.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {EarnAdapter} from "./MintwareYieldVault.t.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

contract EarnScriptVerificationTest is Test {
    VerifyEarnSepolia verifier;
    function setUp() public {
        verifier = new VerifyEarnSepolia();
    }

    function validateCaps(uint256 unit, uint256 globalCap, uint256 userCap) external pure {
        EarnDeploymentConfig.validateCaps(unit, globalCap, userCap);
    }

    function _check(uint8 decimals) internal {
        MockERC20 token = new MockERC20("Asset", "A", decimals);
        EarnAdapter adapter = new EarnAdapter(token);
        MintwareYieldVault vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        MintwarePaymentGateway gateway = new MintwarePaymentGateway(address(vault), address(this));
        uint256 unit = 10 ** uint256(decimals);
        this.validateCaps(unit, 500 * unit, 100 * unit);
        gateway.setGlobalCap(500 * unit);
        gateway.setUserCap(address(123), 100 * unit);
        assertEq(gateway.globalCap(), 500 * unit);
        assertEq(gateway.userCap(address(123)), 100 * unit);
        uint256 aboveDefault = gateway.DEFAULT_REFILL_CAP() + 1;
        uint256 aboveMaximum = gateway.MAX_REFILL_CAP() + 1;
        vm.expectRevert("cap increase needs 48h timelock");
        this.validateCaps(unit, aboveDefault, 0);
        vm.expectRevert("cap exceeds contract maximum");
        this.validateCaps(unit, 0, aboveMaximum);
        bytes32[2] memory roles = [gateway.RELAYER_ROLE(), gateway.PAUSER_ROLE()];
        for (uint256 i; i < roles.length; ++i) {
            bytes32 role = roles[i];
            address seat = address(uint160(100 + i));
            assertTrue(verifier.roleStateMatches(gateway, role, address(this), address(this), false));
            assertFalse(verifier.roleStateMatches(gateway, role, seat, address(this), false));
            gateway.grantRole(role, seat);
            assertEq(gateway.roleGrantEta(role, seat), vm.getBlockTimestamp() + 48 hours);
            assertTrue(verifier.roleStateMatches(gateway, role, seat, address(this), false));
            assertFalse(verifier.roleStateMatches(gateway, role, seat, address(this), true));
            vm.expectRevert(MintwarePaymentGateway.RoleGrantNotReady.selector);
            gateway.applyRoleGrant(role, seat);
            vm.warp(vm.getBlockTimestamp() + 48 hours);
            assertTrue(verifier.roleStateMatches(gateway, role, seat, address(this), false), "matured is still pending");
            gateway.applyRoleGrant(role, seat);
            assertTrue(verifier.roleStateMatches(gateway, role, seat, address(this), true));
            assertFalse(verifier.roleStateMatches(gateway, role, seat, address(this), false));
            gateway.revokeRole(role, seat);
            assertFalse(verifier.roleStateMatches(gateway, role, seat, address(this), true));
        }
    }
    function test_sixDecimals() public { _check(6); }
    function test_eighteenDecimals() public { _check(18); }
    function testFuzz_supportedDecimals(uint8 raw) public { _check(uint8(bound(raw, 0, 36))); }
}
