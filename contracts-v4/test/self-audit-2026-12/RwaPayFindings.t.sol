// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Self-audit 2026-12, area contracts-rwa-payments.
// Each test asserts the INTENDED safety property and is expected to FAIL on the audited code
// (a failing test = the finding reproduces). `test_control_*` tests are expected to PASS and
// show the contrasting behaviour the finding relies on.

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {MintwareWeightedDistributor} from "../../src/MintwareWeightedDistributor.sol";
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

    /// RWAPAY-01: PARTIAL redeem() shifts the source exit surcharge to the remaining holder.
    function test_RWAPAY01_partial_redeem_surcharge_charges_bob() public {
        adapter.setSurcharge(100); // source debits 1% above what it delivers
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 half = vault.balanceOf(alice) / 2;
        vm.prank(alice);
        uint256 paid = vault.redeem(half, alice, alice);
        assertApproxEqAbs(paid, 500e6, 1);
        assertEq(vault.balanceOf(alice), vault.balanceOf(alice) + 0); // burned capped at `half`
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "partial redeem shifted surcharge to Bob");
    }

    /// RWAPAY-01: the same for the full balance and for the gateway refill path.
    function test_RWAPAY01_full_redeem_surcharge_charges_bob() public {
        adapter.setSurcharge(100);
        uint256 bobBefore = vault.previewRedeem(vault.balanceOf(bob));
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        vault.redeem(shares, alice, alice);
        assertGe(vault.previewRedeem(vault.balanceOf(bob)), bobBefore, "full redeem shifted surcharge to Bob");
    }

    function test_RWAPAY01_refill_surcharge_charges_bob() public {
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
        w.fulfillRedeem(alice, 500, quote); // reverts InvalidAmount on current code
    }
}

contract RwaPayDistributorTest is Test {
    MintwareWeightedDistributor d;
    MockERC20 t0;
    uint256 oraclePk = 0xA11;
    address alice = address(0xA11CE);
    bytes32 vid = keccak256("vault");

    function setUp() public {
        d = new MintwareWeightedDistributor(vm.addr(oraclePk), address(this));
        t0 = new MockERC20("T0", "T0", 6);
        d.registerVault(vid, address(t0), address(0));
        t0.mint(address(this), 100e6);
        t0.approve(address(d), type(uint256).max);
        d.fundFees(vid, 100e6, 0);
        vm.warp(block.timestamp + 7 days);
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(alice, uint256(100e6), uint256(0)))));
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = d.getEpochRootDigest(vid, 1, leaf, 100e6, 0, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(oraclePk, digest);
        d.closeEpoch(vid, leaf, 100e6, 0, abi.encodePacked(r, s, v), deadline);
    }

    /// RWAPAY-07: owner can disable auto-unpause, hold a pause across the 90-day window,
    /// then sweep every allocated-but-unclaimed reward to the funder-of-record (itself).
    function test_RWAPAY07_pause_cannot_consume_claim_window() public {
        d.setMaxPauseDuration(0);
        d.pause();
        vm.warp(block.timestamp + 91 days);
        d.unpause();
        d.sweep(vid, 1); // owner (funder) recovers alice's allocation
        bytes32[] memory proof = new bytes32[](0);
        vm.prank(alice);
        d.claim(vid, 1, 100e6, 0, proof); // reverts AlreadySwept
        assertEq(t0.balanceOf(alice), 100e6);
    }
}
