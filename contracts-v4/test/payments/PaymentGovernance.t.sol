// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

contract PaymentGovernanceTest is Test {
    MockERC20 token;
    MintwareYieldVault vault;
    MintwarePaymentGateway gateway;
    address operator = address(0x123);
    function setUp() public {
        token = new MockERC20("USD", "USD", 6);
        MintwareIdleYieldAdapter adapter = new MintwareIdleYieldAdapter(address(token), address(0), address(this), type(uint256).max);
        vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        adapter.setVault(address(vault));
        gateway = new MintwarePaymentGateway(address(vault), address(this));
        vault.setGateway(address(gateway));
        token.mint(address(this), 1000e6);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(1000e6, address(this));
    }
    function test_bothRoleGrantsDelayBoundary_cancel_andInstantRevoke() public {
        for (uint256 i; i < 2; ++i) {
            bytes32 role = i == 0 ? gateway.RELAYER_ROLE() : gateway.PAUSER_ROLE();
            gateway.grantRole(role, operator);
            assertFalse(gateway.hasRole(role, operator));
            uint256 eta = gateway.roleGrantEta(role, operator);
            vm.warp(eta - 1);
            vm.expectRevert(MintwarePaymentGateway.RoleGrantNotReady.selector); gateway.applyRoleGrant(role, operator);
            gateway.cancelRoleGrant(role, operator);
            vm.warp(eta);
            vm.expectRevert(MintwarePaymentGateway.RoleGrantNotReady.selector); gateway.applyRoleGrant(role, operator);
            gateway.grantRole(role, operator);
            vm.warp(vm.getBlockTimestamp() + 48 hours); gateway.applyRoleGrant(role, operator);
            assertTrue(gateway.hasRole(role, operator));
            vm.expectRevert(MintwarePaymentGateway.RoleGrantNotReady.selector); gateway.applyRoleGrant(role, operator);
            gateway.revokeRole(role, operator);
            assertFalse(gateway.hasRole(role, operator));
            gateway.grantRole(role, operator);
            gateway.revokeRole(role, operator); // revocation cancels a pending grant too
            vm.warp(vm.getBlockTimestamp() + 48 hours);
            vm.expectRevert(MintwarePaymentGateway.RoleGrantNotReady.selector); gateway.applyRoleGrant(role, operator);
        }
    }
    function test_reproposalResetsDelay_andRoleQueuesAreIndependent() public {
        bytes32 relayer = gateway.RELAYER_ROLE();
        bytes32 pauser = gateway.PAUSER_ROLE();
        gateway.grantRole(relayer, operator);
        gateway.grantRole(pauser, operator);
        vm.warp(vm.getBlockTimestamp() + 47 hours);
        gateway.grantRole(relayer, operator);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        gateway.applyRoleGrant(pauser, operator);
        vm.expectRevert(MintwarePaymentGateway.RoleGrantNotReady.selector); gateway.applyRoleGrant(relayer, operator);
        vm.prank(operator); vm.expectRevert(); gateway.grantRole(relayer, operator);
        vm.prank(operator); vm.expectRevert(); gateway.applyRoleGrant(relayer, operator);
        vm.prank(operator); vm.expectRevert(); gateway.cancelRoleGrant(relayer, operator);
        vm.prank(operator); vm.expectRevert(); gateway.revokeRole(pauser, address(this));
        vm.prank(operator); gateway.renounceRole(pauser, operator);
        assertFalse(gateway.hasRole(pauser, operator));
        vm.prank(operator); gateway.renounceRole(relayer, operator);
        assertEq(gateway.roleGrantEta(relayer, operator), 0);
    }
    function test_pauserCanPauseAndUnpause_directVaultExitAlwaysOpen() public {
        bytes32 role = gateway.PAUSER_ROLE();
        gateway.grantRole(role, operator);
        vm.prank(operator); vm.expectRevert(); gateway.pause();
        vm.warp(vm.getBlockTimestamp() + 48 hours); gateway.applyRoleGrant(role, operator);
        vm.prank(operator); gateway.pause();
        assertTrue(gateway.paused());
        assertEq(vault.redeem(vault.balanceOf(address(this)), address(this), address(this)), 1000e6);
        vm.prank(operator); gateway.unpause();
        assertFalse(gateway.paused());
    }
    function testFuzz_relayerCannotRefillBeforeDelay_thenPaysOnlyBuffer(uint96 raw) public {
        uint256 amount = bound(raw, 1, 1000e6);
        address buffer = address(0x456);
        gateway.proposeBuffer(buffer);
        vm.warp(vm.getBlockTimestamp() + 48 hours); gateway.acceptBuffer();
        bytes32 role = gateway.RELAYER_ROLE();
        gateway.grantRole(role, operator);
        uint256 shares = vault.convertToShares(amount);
        vm.prank(operator); vm.expectRevert(); gateway.refill(bytes32(uint256(1)), address(this), shares);
        assertEq(token.balanceOf(buffer), 0);
        assertEq(vault.balanceOf(address(this)), 1000e9);
        vm.warp(vm.getBlockTimestamp() + 48 hours); gateway.applyRoleGrant(role, operator);
        vm.prank(operator); uint256 paid = gateway.refill(bytes32(uint256(1)), address(this), shares);
        assertEq(paid, amount);
        assertEq(token.balanceOf(buffer), amount);
        assertEq(token.balanceOf(operator), 0);
    }
    function test_vaultOwnershipHandoff_cancel_andRenounceDisabled() public {
        vault.transferOwnership(operator);
        assertEq(vault.owner(), address(this));
        vm.prank(operator); vm.expectRevert(); vault.pause();
        vault.transferOwnership(address(0));
        vm.prank(operator); vm.expectRevert(); vault.acceptOwnership();
        vault.transferOwnership(operator);
        vm.prank(operator); vault.acceptOwnership();
        assertEq(vault.owner(), operator);
        assertEq(vault.pendingOwner(), address(0));
        vm.expectRevert(); vault.pause();
        vm.prank(operator); vm.expectRevert(MintwareYieldVault.RenounceDisabled.selector); vault.renounceOwnership();
    }
}
