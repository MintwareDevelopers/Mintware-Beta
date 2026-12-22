// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {EarnAdapter} from "../payments/MintwareYieldVault.t.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// Regressions: the redeeming member bears source surcharges.
contract RwaPaymentsRegression is Test {
    MockERC20 token;
    EarnAdapter adapter;
    MintwareYieldVault vault;
    MintwarePaymentGateway gateway;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address buffer = address(0xCAFE);

    function setUp() public {
        token = new MockERC20("USD", "USD", 6);
        adapter = new EarnAdapter(token);
        vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        gateway = new MintwarePaymentGateway(address(vault), address(this));
        vault.setGateway(address(gateway));
        token.mint(alice, 1_000e6);
        token.mint(bob, 1_000e6);
        vm.startPrank(alice);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(1_000e6, alice);
        gateway.proposeBuffer(buffer);
        vm.stopPrank();
        vm.startPrank(bob);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(1_000e6, bob);
        vm.stopPrank();
        vm.warp(200_000);
        vm.prank(alice);
        gateway.acceptBuffer();
    }

    function test_redeem_surcharge_must_not_charge_other_holder() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 paid = vault.redeem(shares, alice, alice);
        assertGt(paid, 0);
        assertLt(paid, 1_000e6, "redeemer bears surcharge");
        assertEq(vault.balanceOf(alice), 0);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "redeemer shifted surcharge to Bob");
    }

    function test_refill_surcharge_must_not_charge_other_holder() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 paid = gateway.refill(bytes32(uint256(1)), alice, vault.balanceOf(alice));
        assertGt(paid, 0);
        assertLt(paid, 1_000e6, "redeemer bears surcharge");
        assertEq(token.balanceOf(buffer), paid);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "refill shifted surcharge to Bob");
    }

    function test_partial_refill_event_must_report_actual_burn() public {
        adapter.setLiquid(100e6);
        uint256 beforeShares = vault.balanceOf(alice);
        vm.recordLogs();
        uint256 paid = gateway.refill(bytes32(uint256(1)), alice, beforeShares);
        assertEq(paid, 100e6);
        uint256 actualBurned = beforeShares - vault.balanceOf(alice);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 signature = keccak256("Refilled(bytes32,address,address,uint256,uint256)");
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(gateway) && logs[i].topics[0] == signature) {
                found = true;
                (uint256 delivered, uint256 reportedBurned) = abi.decode(logs[i].data, (uint256, uint256));
                assertEq(delivered, paid);
                assertEq(reportedBurned, actualBurned, "event overstates burned shares");
            }
        }
        assertTrue(found);
    }
}
