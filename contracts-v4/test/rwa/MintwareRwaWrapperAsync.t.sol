// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {WrapperIssuerFixture} from "./MintwareRwaWrapper.t.sol";

contract MintwareRwaWrapperAsyncTest is Test {
    WrapperIssuerFixture internal token;
    MintwareRwaWrapper internal w;
    address internal alice = address(0xa);
    address internal bob = address(0xb);
    address internal operator = address(0xc);
    function setUp() public virtual {
        token = new WrapperIssuerFixture();
        w = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, true,
            MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), token.isRebasing.selector),
            MintwareRwaWrapper.RedemptionMode.Async);
        token.setEligible(address(this)); token.setEligible(address(w)); token.setEligible(bob);
        w.proposeAddition(address(this)); vm.warp(block.timestamp + 48 hours); w.confirmAddition(address(this));
        token.issue(address(this), 10000); token.approve(address(w), type(uint256).max);
        w.deposit(1000, alice);
    }
    function request(uint256 amount) internal { vm.prank(alice); assertEq(w.requestRedeem(amount, alice, alice), 0); }
    function testRequestPartialFullClaimCancel() public {
        request(800); assertEq(w.circulatingSupply(), 200); assertEq(w.balanceOf(address(w)), 800);
        w.fulfillRedeem(alice, 300, 300);
        assertEq(w.pendingRedeemRequest(0, alice), 500); assertEq(w.claimableRedeemRequest(0, alice), 300);
        vm.prank(alice); assertEq(w.withdraw(100, bob, alice), 100);
        vm.prank(alice); w.cancelRedeem(200, alice);
        w.fulfillRedeem(alice, 300, 300);
        vm.prank(alice); assertEq(w.redeem(500, bob, alice), 500);
        assertEq(token.balanceOf(bob), 600); assertEq(w.totalSupply(), 400);
        assertEq(w.claimableReserve(), 0); assertEq(w.totalPendingShares(), 0);
        vm.prank(alice); vm.expectRevert(); w.cancelRedeem(1, alice);
        vm.prank(alice); vm.expectRevert(); w.redeem(1, bob, alice);
    }
    function testOperatorsAllowanceRevocationAndControllerOwnership() public {
        vm.prank(operator); vm.expectRevert(); w.requestRedeem(100, bob, alice);
        vm.prank(alice); w.approve(operator, 100);
        vm.prank(operator); w.requestRedeem(100, bob, alice);
        assertEq(w.allowance(alice, operator), 0);
        vm.prank(bob); w.cancelRedeem(100, bob); assertEq(w.balanceOf(bob), 100);
        vm.prank(alice); assertTrue(w.setOperator(operator, true));
        vm.prank(operator); w.requestRedeem(100, alice, alice);
        w.fulfillRedeem(alice, 100, 100);
        vm.prank(alice); w.setOperator(operator, false);
        vm.prank(operator); vm.expectRevert(MintwareRwaWrapper.Unauthorized.selector); w.redeem(100, bob, alice);
        vm.prank(alice); w.approve(operator, 100); // ERC20 allowance alone cannot claim.
        vm.prank(operator); vm.expectRevert(MintwareRwaWrapper.Unauthorized.selector); w.withdraw(100, bob, alice);
        vm.prank(alice); w.setOperator(operator, true);
        vm.prank(operator); w.redeem(100, bob, alice);
    }
    function testFreezeAndPausePreserveClaims() public {
        request(500); w.fulfillRedeem(alice, 300, 300); w.setRequestsPaused(true);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.UnderlyingPaused.selector); w.requestRedeem(1, alice, alice);
        w.freeze(alice);
        vm.prank(alice); vm.expectRevert(); w.redeem(300, bob, alice);
        assertEq(w.claimableRedeemAssets(alice), 300); w.unfreeze(alice);
        token.setFrozen(alice, true);
        vm.prank(alice); vm.expectRevert(); w.redeem(300, bob, alice);
        token.setFrozen(alice, false);
        vm.prank(alice); w.redeem(300, bob, alice);
        vm.prank(alice); w.cancelRedeem(200, alice); // Pause permits cancellation too.
        w.setRequestsPaused(false); token.setPaused(true);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.UnderlyingPaused.selector); w.requestRedeem(1, alice, alice);
    }
    function testFulfilAuthorizationQuoteAndReserveIsolation() public {
        request(500);
        vm.prank(operator); vm.expectRevert(MintwareRwaWrapper.Unauthorized.selector); w.fulfillRedeem(alice, 500, 500);
        vm.expectRevert(); w.fulfillRedeem(alice, 501, 501);
        // Self-audit RWAPAY-06: the third argument is a floor; the earmark is always the live quote,
        // so a lower floor cannot buy a preferential rate and a higher one reverts.
        vm.expectRevert(MintwareRwaWrapper.InvalidAmount.selector); w.fulfillRedeem(alice, 500, 501);
        uint256 snap = vm.snapshotState();
        w.fulfillRedeem(alice, 500, 499); assertEq(w.claimableRedeemAssets(alice), 500);
        assertTrue(vm.revertToState(snap));
        w.fulfillRedeem(alice, 500, 500); token.seize(address(w), 250);
        assertEq(w.backingAvailable(), 250); assertEq(w.convertToAssets(500), 250);
        assertEq(w.recover(), 0); assertEq(w.surplus(), 0);
        vm.expectRevert(MintwareRwaWrapper.BackingDeficit.selector); w.deposit(1, alice);
        request(500); w.fulfillRedeem(alice, 500, 250);
        vm.prank(alice); assertEq(w.redeem(1000, bob, alice), 750);
        assertEq(w.totalBacking(), 0);
    }
    function testReserveSeizureFailsClosedAndReplenishmentRestores() public {
        request(1000); w.fulfillRedeem(alice, 1000, 1000); token.seize(address(w), 1);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.BackingDeficit.selector); w.redeem(1, bob, alice);
        assertEq(w.claimableRedeemAssets(alice), 1000); token.issue(address(w), 1);
        vm.prank(alice); w.redeem(1000, bob, alice);
    }
    function testClaimTaxRollbackAndCallback() public {
        request(1000); w.fulfillRedeem(alice, 1000, 1000); token.setTaxed(true);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.InexactTransfer.selector); w.redeem(1000, bob, alice);
        assertEq(w.claimableReserve(), 1000); assertEq(w.totalSupply(), 1000);
        token.setTaxed(false);
        token.setEligible(address(token)); w.proposeAddition(address(token));
        vm.warp(block.timestamp + 48 hours); w.confirmAddition(address(token));
        token.setCallback(address(w));
        vm.prank(alice); w.redeem(1000, bob, alice); assertFalse(token.callbackSucceeded());
    }
    function testInterfacesAndPreviews() public {
        bytes4 redemption = bytes4(keccak256("requestRedeem(uint256,address,address)")) ^ bytes4(keccak256("pendingRedeemRequest(uint256,address)")) ^ bytes4(keccak256("claimableRedeemRequest(uint256,address)"));
        bytes4 operators = bytes4(keccak256("setOperator(address,bool)")) ^ bytes4(keccak256("isOperator(address,address)"));
        assertEq(bytes32(redemption), bytes32(bytes4(0x620ee8e4))); assertEq(bytes32(operators), bytes32(bytes4(0xe3bc4e65)));
        assertTrue(w.supportsInterface(redemption)); assertTrue(w.supportsInterface(operators));
        assertTrue(w.supportsInterface(0x01ffc9a7)); assertTrue(w.supportsInterface(0x2f0a18c5));
        assertFalse(w.supportsInterface(0xffffffff)); assertFalse(w.supportsInterface(0xce3bbe50));
        assertEq(w.share(), address(w)); assertEq(w.asset(), address(token));
        vm.expectRevert(MintwareRwaWrapper.AsyncPreview.selector); w.previewRedeem(0);
        vm.expectRevert(MintwareRwaWrapper.AsyncPreview.selector); w.previewWithdraw(0);
        assertEq(w.previewDeposit(100), 100); assertEq(w.previewMint(100), 100);
        assertEq(w.pendingRedeemRequest(1, alice), 0); assertEq(w.maxRedeem(alice), 0);
        request(100); w.fulfillRedeem(alice, 100, 100);
        assertEq(w.maxRedeem(alice), 100); assertEq(w.maxWithdraw(alice), 100);
    }
    function testUnderlyingPauseRetainsFulfilledClaim() public {
        request(100); w.fulfillRedeem(alice, 100, 100); token.setPaused(true);
        vm.prank(alice); vm.expectRevert(bytes("issuer control")); w.redeem(100, bob, alice);
        assertEq(w.claimableRedeemAssets(alice), 100);
        token.setPaused(false); vm.prank(alice); w.redeem(100, bob, alice);
    }
    function testSynchronousDepositsOperatorOverloadsAndRecovery() public {
        request(100); w.fulfillRedeem(alice, 100, 100);
        w.setOperator(operator, true);
        vm.prank(operator); assertEq(w.deposit(50, alice, address(this)), 50);
        vm.prank(operator); assertEq(w.mint(50, alice, address(this)), 50);
        assertEq(w.claimableRedeemAssets(alice), 100);
        token.issue(address(w), 40); assertEq(w.recover(), 40);
        assertEq(w.balanceOf(address(0xfee)), 40); assertEq(w.claimableReserve(), 100);
        w.setOperator(operator, false);
        vm.prank(operator); vm.expectRevert(); w.deposit(1, alice, address(this));
    }
    function testWithdrawRoundingAndZeroBackingClaim() public {
        request(1000); token.seize(address(w), 333); w.fulfillRedeem(alice, 1000, 667);
        vm.prank(alice); assertEq(w.withdraw(1, bob, alice), 2);
        vm.prank(alice); assertEq(w.redeem(998, bob, alice), 666);
        assertEq(w.claimableReserve(), 0);
        w.deposit(10, alice); request(10); token.seize(address(w), 10); w.fulfillRedeem(alice, 10, 0);
        vm.prank(alice); assertEq(w.redeem(10, bob, alice), 0);
        assertEq(w.totalSupply(), 0);
    }
    function testSyncRejectsAsyncRequestAndInvalidRequests() public {
        MintwareRwaWrapper sync = new MintwareRwaWrapper(address(token), address(this), 0, 0, false,
            MintwareRwaWrapper.Admission(true, address(0xfee), 0, 0, 0), MintwareRwaWrapper.RedemptionMode.Sync);
        vm.expectRevert(MintwareRwaWrapper.AsyncOnly.selector); sync.requestRedeem(1, alice, alice);
        vm.expectRevert(MintwareRwaWrapper.AsyncOnly.selector); sync.fulfillRedeem(alice, 1, 1);
        assertFalse(sync.supportsInterface(0x620ee8e4));
        vm.prank(alice); vm.expectRevert(); w.requestRedeem(0, alice, alice);
        vm.prank(alice); vm.expectRevert(); w.requestRedeem(1, address(0), alice);
        vm.prank(alice); vm.expectRevert(); w.requestRedeem(1001, alice, alice);
    }
    function testFuzzShortfallBothOrders(uint16 lossRaw, bool reverse) public {
        vm.prank(alice); w.transfer(bob, 500);
        request(500); vm.prank(bob); w.requestRedeem(500, bob, bob);
        uint256 loss = bound(lossRaw, 0, 1000); token.seize(address(w), loss);
        address first = reverse ? alice : bob; address second = reverse ? bob : alice;
        uint256 firstAssets = w.convertToAssets(500); w.fulfillRedeem(first, 500, firstAssets);
        uint256 secondAssets = w.convertToAssets(500); w.fulfillRedeem(second, 500, secondAssets);
        assertLe(secondAssets - firstAssets, 1);
        vm.prank(first); w.redeem(500, bob, first);
        vm.prank(second); w.redeem(500, bob, second);
        assertEq(token.balanceOf(bob), 1000 - loss); assertEq(w.totalSupply(), 0);
    }
}
