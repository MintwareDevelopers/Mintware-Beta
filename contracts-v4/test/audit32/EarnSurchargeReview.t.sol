// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MintwareYieldVaultTest} from "../payments/MintwareYieldVault.t.sol";

/// @notice Internal-audit conditional-adapter evidence, not a claim that installed Aave/4626 sources surcharge.
contract EarnSurchargeReview is MintwareYieldVaultTest {
    function test_audit_redeem_surcharge_is_socialized() public {
        uint256 shares = _deposit(alice, 1_000e6);
        _deposit(bob, 1_000e6);
        adapter.setSurcharge(100);
        uint256 before = vault.convertToAssets(vault.balanceOf(bob));
        vm.prank(alice);
        uint256 paid = vault.redeem(shares, alice, alice);
        assertEq(paid, 1_000e6);
        assertEq(vault.balanceOf(alice), 0);
        assertApproxEqAbs(before - vault.convertToAssets(vault.balanceOf(bob)), 10e6, 1);
    }

    function test_audit_gateway_surcharge_is_socialized() public {
        uint256 shares = _deposit(alice, 1_000e6);
        _deposit(bob, 1_000e6);
        gateway.destination(vault, alice, destination);
        adapter.setSurcharge(100);
        uint256 before = vault.convertToAssets(vault.balanceOf(bob));
        assertEq(gateway.redeem(vault, alice, shares), 1_000e6);
        assertApproxEqAbs(before - vault.convertToAssets(vault.balanceOf(bob)), 10e6, 1);
    }
}
