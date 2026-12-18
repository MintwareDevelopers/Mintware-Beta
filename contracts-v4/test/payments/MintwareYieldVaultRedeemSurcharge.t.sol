// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {EarnAdapter} from "./MintwareYieldVault.t.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @notice Regression for self-audit 2026-12 RWAPAY-01: a source exit surcharge on redeem() or
///         gatewayRedeem() is borne by the redeemer (smaller payout), never by remaining holders.
contract MintwareYieldVaultRedeemSurchargeTest is Test {
    MockERC20 token;
    EarnAdapter adapter;
    MintwareYieldVault vault;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address gw;
    address dest = address(0xCAFE);

    function setUp() public {
        token = new MockERC20("USD", "USD", 6);
        adapter = new EarnAdapter(token);
        vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        gw = address(new GatewayStub());
        vault.setGateway(gw);
        GatewayStub(gw).setBuffer(alice, dest);
        vm.prank(gw);
        vault.registerDestination(alice, dest);
        _fund(alice);
        _fund(bob);
    }

    function _fund(address who) internal {
        token.mint(who, 1_000e6);
        vm.startPrank(who);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(1_000e6, who);
        vm.stopPrank();
    }

    function test_partialRedeem_surchargeBorneByRedeemer() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 bal = vault.balanceOf(alice);
        uint256 half = bal / 2;
        vm.prank(alice);
        uint256 paid = vault.redeem(half, alice, alice);
        assertEq(vault.balanceOf(alice), bal - half, "burned exactly the offered shares");
        assertLt(paid, 500e6, "redeemer paid the surcharge");
        assertApproxEqAbs(paid, 495e6, 1e4);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "surcharge shifted to Bob");
    }

    function test_fullRedeem_surchargeBorneByRedeemer() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        vault.redeem(shares, alice, alice);
        assertEq(vault.balanceOf(alice), 0);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "surcharge shifted to Bob");
        // The withheld shortfall stays in the vault for Bob: his claim is still ~1000.
        assertApproxEqAbs(vault.previewRedeem(vault.balanceOf(bob)), 1_000e6, 1e4);
    }

    function test_gatewayRedeem_surchargeBorneByMember() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 shares = vault.convertToShares(500e6);
        vm.prank(gw);
        uint256 paid = vault.gatewayRedeem(alice, shares);
        assertGt(paid, 0);
        assertLt(paid, 500e6);
        assertEq(token.balanceOf(dest), paid);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "surcharge shifted to Bob");
    }

    function test_noSurcharge_redeemUnchanged() public {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 paid = vault.redeem(shares, alice, alice);
        assertApproxEqAbs(paid, 1_000e6, 1);
        assertEq(vault.balanceOf(alice), 0);
    }
}

contract GatewayStub {
    mapping(address => address) public bufferOf;
    function setBuffer(address member, address destination) external { bufferOf[member] = destination; }
}
