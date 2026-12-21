// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Self-audit 2026-12, area contracts-rwa-payments.
// Regressions assert the corrected safety properties.

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {EarnAdapter} from "../payments/MintwareYieldVault.t.sol";
import {WrapperIssuerFixture} from "../rwa/MintwareRwaWrapper.t.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

contract RwaPayEarnTest is Test {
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

    /// RWAPAY-01: partial redeem charges the source exit surcharge to the redeemer.
    function test_RWAPAY01_partial_redeem_surcharge_protects_bob() public {
        adapter.setSurcharge(100); // source debits 1% above what it delivers
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 beforeShares = vault.balanceOf(alice);
        uint256 half = beforeShares / 2;
        vm.prank(alice);
        uint256 paid = vault.redeem(half, alice, alice);
        assertGt(paid, 0);
        assertLt(paid, 500e6);
        assertEq(vault.balanceOf(alice), beforeShares - half);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "partial redeem shifted surcharge to Bob");
    }

    /// RWAPAY-01: the same for the full balance and for the gateway refill path.
    function test_RWAPAY01_full_redeem_surcharge_protects_bob() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        vault.redeem(shares, alice, alice);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "full redeem shifted surcharge to Bob");
    }

    function test_RWAPAY01_refill_surcharge_protects_bob() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 paid = gateway.refill(bytes32(uint256(1)), alice, vault.convertToShares(500e6));
        assertGt(paid, 0);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "refill shifted surcharge to Bob");
    }

    /// Control: withdraw() charges the exiting holder (reverts rather than socialise) — passes.
    function test_control_withdraw_charges_exiter() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        vm.prank(alice);
        vault.withdraw(500e6, alice, alice);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore);
    }

    /// RWAPAY-02: Refilled event reports requested shares, not shares actually burned.
    function test_RWAPAY02_partial_refill_event_reports_actual_burn() public {
        adapter.setLiquid(100e6);
        uint256 beforeShares = vault.balanceOf(alice);
        uint256 req = vault.convertToShares(500e6);
        vm.recordLogs();
        uint256 paid = gateway.refill(bytes32(uint256(1)), alice, req);
        assertEq(paid, 100e6);
        uint256 actualBurned = beforeShares - vault.balanceOf(alice);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("Refilled(bytes32,address,address,uint256,uint256)");
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(gateway) && logs[i].topics[0] == sig) {
                found = true;
                (, uint256 reported) = abi.decode(logs[i].data, (uint256, uint256));
                assertEq(reported, actualBurned, "event overstates burned shares");
            }
        }
        assertTrue(found);
    }
}

contract RwaPayWrapperTest is Test {
    WrapperIssuerFixture token;
    MintwareRwaWrapper w;
    address alice = address(0xa);
    address bob = address(0xb);

    function setUp() public {
        token = new WrapperIssuerFixture();
        w = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, true,
            MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), token.isRebasing.selector),
            MintwareRwaWrapper.RedemptionMode.Async);
        token.setEligible(address(this)); token.setEligible(address(w)); token.setEligible(bob);
        w.proposeAddition(address(this)); vm.warp(block.timestamp + 48 hours); w.confirmAddition(address(this));
        token.issue(address(this), 10000); token.approve(address(w), type(uint256).max);
        w.deposit(1000, alice);
        token.issue(bob, 10);
    }

    /// RWAPAY-06: during a shortfall the issuer's exact-quote fulfil can be front-run by a tiny donation.
    function test_RWAPAY06_fulfil_quote_not_griefable_by_donation() public {
        vm.prank(alice); w.requestRedeem(500, alice, alice);
        token.seize(address(w), 250); // backing 750 vs 1000 supply
        uint256 quote = w.convertToAssets(500); // issuer reads 375
        assertEq(quote, 375);
        vm.prank(bob); token.transfer(address(w), 2); // front-running 2-unit donation
        w.fulfillRedeem(alice, 500, quote); // a small donation cannot invalidate the quoted fulfilment
    }
}
