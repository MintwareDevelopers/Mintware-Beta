// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MintwareYieldVaultTest} from "../payments/MintwareYieldVault.t.sol";

/// @notice Internal-audit conditional-adapter evidence, not a claim that installed Aave/4626 sources surcharge.
contract EarnSurchargeReview is MintwareYieldVaultTest {
    // Self-audit 2026-12 RWAPAY-01 fixed: the redeemer now bears the surcharge (payout cut by it);
    // these tests previously asserted the surcharge was socialized onto Bob.
    function test_audit_redeem_surcharge_borne_by_redeemer() public {
        uint256 shares = _deposit(alice, 1_000e6);
        _deposit(bob, 1_000e6);
        adapter.setSurcharge(100);
        uint256 before = vault.convertToAssets(vault.balanceOf(bob));
        vm.prank(alice);
        uint256 paid = vault.redeem(shares, alice, alice);
        assertApproxEqAbs(paid, 990e6, 1e4);
        assertEq(vault.balanceOf(alice), 0);
        assertGe(vault.convertToAssets(vault.balanceOf(bob)), before);
    }

    function test_audit_gateway_surcharge_borne_by_member() public {
        uint256 shares = _deposit(alice, 1_000e6);
        _deposit(bob, 1_000e6);
        gateway.destination(vault, alice, destination);
        adapter.setSurcharge(100);
        uint256 before = vault.convertToAssets(vault.balanceOf(bob));
        assertApproxEqAbs(gateway.redeem(vault, alice, shares), 990e6, 1e4);
        assertGe(vault.convertToAssets(vault.balanceOf(bob)), before);
    }
}
