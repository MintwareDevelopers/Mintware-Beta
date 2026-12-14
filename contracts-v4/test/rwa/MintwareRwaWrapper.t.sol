// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";

/// Fresh issuer fixture: custody allowlist is independent of wrapper mint/redeem list.
contract WrapperIssuerFixture is ERC20 {
    bool public paused;
    bool public taxed;
    bool public broken;
    bool public senderTax;
    address public callback;
    bool public callbackSucceeded;
    bool private inCallback;
    function canTransfer(address from, address to, uint256) external view returns (bool) { return !paused && !frozen[from] && !frozen[to] && eligible[from] && eligible[to]; }
    function setSenderTax(bool value) external { senderTax = value; }
    function setCallback(address value) external { callback = value; }
    mapping(address => bool) public frozen;
    mapping(address => bool) public eligible;
    constructor() ERC20("Issuer claim", "X") {}
    function decimals() public pure override returns (uint8) { return 6; }
    function seize(address who, uint256 amount) external { _burn(who, amount); }
    bool public isRebasing;
    function setRebasing(bool value) external { isRebasing = value; }
    function delist(address who) external { eligible[who] = false; }
    function setPaused(bool value) external { paused = value; }
    function setFrozen(address who, bool value) external { frozen[who] = value; }
    function setEligible(address who) external { eligible[who] = true; }
    function setTaxed(bool value) external { taxed = value; }
    function setBroken(bool value) external { broken = value; }
    function pauseStatus() external view returns (bool) { require(!broken); return paused; }
    function issue(address who, uint256 amount) external { _mint(who, amount); }
    function _update(address from, address to, uint256 amount) internal override {
        require(!paused && !frozen[from] && !frozen[to], "issuer control");
        require((from == address(0) || eligible[from]) && (to == address(0) || eligible[to]), "custody list");
        uint256 tax = taxed && from != address(0) && to != address(0) ? amount / 100 : 0;
        if (callback != address(0) && !inCallback && from != address(0)) {
            inCallback = true;
            (callbackSucceeded,) = callback.call(abi.encodeWithSignature("mint(address,uint256)", to, 0));
            inCallback = false;
        }
        if (senderTax && from != address(0) && to != address(0)) super._update(from, address(0), 1);
        super._update(from, to, amount - tax);
        if (tax > 0) super._update(from, address(0), tax);
    }
}

contract MintwareRwaWrapperTest is Test {
    WrapperIssuerFixture internal token;
    MintwareRwaWrapper internal wrapper;
    address internal alice = address(0xa);
    address internal bob = address(0xb);
    address internal outsider = address(0xc);
    function setUp() public virtual {
        token = new WrapperIssuerFixture();
        wrapper = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, false, MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), bytes4(0)), MintwareRwaWrapper.RedemptionMode.Sync);
        token.setEligible(address(wrapper)); token.setEligible(alice); token.setEligible(bob); token.setEligible(address(this));
        wrapper.proposeAddition(alice); wrapper.proposeAddition(bob);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        wrapper.confirmAddition(alice); wrapper.confirmAddition(bob);
        token.issue(alice, 1e24);
        vm.prank(alice); token.approve(address(wrapper), type(uint256).max);
    }
    function testMetadataAndDefaultFreezeOff() public {
        assertEq(wrapper.name(), "wIssuer claim"); assertEq(wrapper.symbol(), "wX"); assertEq(wrapper.decimals(), 6);
        assertFalse(wrapper.freezeEnabled()); vm.expectRevert(MintwareRwaWrapper.FreezeDisabled.selector); wrapper.freeze(alice);
    }
    function testMintRedeemAndOpenSecondary() public {
        vm.prank(alice); wrapper.mint(outsider, 100);
        vm.prank(outsider); wrapper.transfer(bob, 100);
        vm.prank(bob); wrapper.redeem(alice, 100);
        assertEq(wrapper.totalSupply(), 0); assertEq(token.balanceOf(alice), 1e24);
    }
    function testUnlistedAndRecipientRefused() public {
        vm.prank(outsider); vm.expectRevert(MintwareRwaWrapper.Unauthorized.selector); wrapper.mint(outsider, 10);
        vm.prank(alice); wrapper.mint(outsider, 100);
        vm.prank(outsider); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingIneligible.selector, outsider)); wrapper.redeem(outsider, 100);
        vm.prank(alice); wrapper.mint(alice, 100);
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingIneligible.selector, outsider)); wrapper.redeem(outsider, 100);
    }
    function testTimelockRemovalAndRotation() public {
        wrapper.proposeAddition(outsider);
        vm.expectRevert(MintwareRwaWrapper.TimelockActive.selector); wrapper.confirmAddition(outsider);
        wrapper.remove(outsider); vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.expectRevert(MintwareRwaWrapper.NothingPending.selector); wrapper.confirmAddition(outsider);
        wrapper.remove(alice); assertFalse(wrapper.approved(alice));
        wrapper.proposeAddition(alice); wrapper.proposeIssuer(bob);
        vm.prank(bob); vm.expectRevert(MintwareRwaWrapper.TimelockActive.selector); wrapper.acceptIssuer();
        vm.warp(vm.getBlockTimestamp() + 48 hours); vm.prank(bob); wrapper.acceptIssuer();
        vm.expectRevert(MintwareRwaWrapper.Unauthorized.selector); wrapper.proposeAddition(alice);
        vm.prank(bob); vm.expectRevert(MintwareRwaWrapper.NothingPending.selector); wrapper.confirmAddition(alice);
        vm.prank(bob); wrapper.proposeAddition(alice); vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.prank(bob); wrapper.confirmAddition(alice); assertTrue(wrapper.approved(alice));
    }
    function testTaxRejectedBothDirections() public {
        token.setTaxed(true); vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.InexactTransfer.selector); wrapper.mint(alice, 1000);
        assertEq(wrapper.totalSupply(), 0);
        token.setTaxed(false); vm.prank(alice); wrapper.mint(alice, 1000);
        token.setTaxed(true); vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.InexactTransfer.selector); wrapper.redeem(alice, 1000);
        assertEq(wrapper.totalSupply(), 1000); assertEq(token.balanceOf(address(wrapper)), 1000);
    }
    function testPauseFreezeAndFailedRead() public {
        vm.prank(alice); wrapper.mint(alice, 100);
        token.setPaused(true);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.UnderlyingPaused.selector); wrapper.mint(alice, 1);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.UnderlyingPaused.selector); wrapper.redeem(alice, 1);
        vm.prank(alice); wrapper.transfer(outsider, 10);
        token.setPaused(false); token.setFrozen(address(wrapper), true);
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingFrozen.selector, address(wrapper))); wrapper.redeem(alice, 1);
        vm.prank(alice); wrapper.transfer(outsider, 10);
        token.setFrozen(address(wrapper), false); token.setBroken(true);
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.ControlUnavailable.selector, token.pauseStatus.selector)); wrapper.mint(alice, 1);
    }
    function testSenderTaxAndReentrancyRejected() public {
        token.setSenderTax(true);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.InexactTransfer.selector); wrapper.mint(alice, 100);
        token.setSenderTax(false);
        wrapper.proposeAddition(address(token)); vm.warp(vm.getBlockTimestamp() + 48 hours); wrapper.confirmAddition(address(token));
        token.setCallback(address(wrapper));
        vm.prank(alice); wrapper.mint(alice, 100);
        assertFalse(token.callbackSucceeded()); assertEq(wrapper.totalSupply(), 100);
        vm.prank(alice); wrapper.redeem(alice, 100);
        assertFalse(token.callbackSucceeded()); assertEq(wrapper.totalSupply(), 0);
    }
    function testUnderlyingAccountFreezeAndRemoval() public {
        vm.prank(alice); wrapper.mint(alice, 100);
        token.setFrozen(bob, true);
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingFrozen.selector, bob)); wrapper.redeem(bob, 1);
        token.setFrozen(bob, false); token.setFrozen(alice, true);
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingFrozen.selector, alice)); wrapper.mint(alice, 1);
        vm.prank(alice); wrapper.transfer(outsider, 10);
        token.setFrozen(alice, false); wrapper.remove(alice);
        vm.prank(alice); wrapper.redeem(alice, 1);
        wrapper.proposeIssuer(bob); wrapper.cancelIssuer(); vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.prank(bob); vm.expectRevert(MintwareRwaWrapper.Unauthorized.selector); wrapper.acceptIssuer();
    }
    function testOptInFreeze() public {
        MintwareRwaWrapper w = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, true, MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), bytes4(0)), MintwareRwaWrapper.RedemptionMode.Sync);
        token.setEligible(address(w)); w.proposeAddition(alice); vm.warp(vm.getBlockTimestamp() + 48 hours); w.confirmAddition(alice);
        vm.startPrank(alice); token.approve(address(w), 100); w.mint(alice, 100); vm.stopPrank();
        vm.prank(outsider); vm.expectRevert(MintwareRwaWrapper.Unauthorized.selector); w.freeze(alice);
        w.freeze(alice); vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.WrapperFrozen.selector, alice)); w.transfer(bob, 1);
        w.unfreeze(alice); vm.prank(alice); w.transfer(bob, 1);
    }
    function testShortfallFairExitsAndMintHalt() public {
        vm.prank(alice); wrapper.deposit(100, outsider);
        vm.prank(alice); wrapper.mint(uint256(100), bob);
        token.seize(address(wrapper), 50);
        assertEq(wrapper.totalBacking(), 150); assertEq(wrapper.backingRatio(), 7500);
        assertEq(wrapper.convertToAssets(100), 75);
        vm.prank(alice); assertEq(wrapper.maxDeposit(alice), 0);
        vm.prank(alice); vm.expectRevert(MintwareRwaWrapper.BackingDeficit.selector); wrapper.deposit(1, alice);
        vm.expectEmit(false, false, false, true);
        emit MintwareRwaWrapper.BackingShortfall(150, 200);
        assertFalse(wrapper.checkBacking());
        vm.prank(outsider); assertEq(wrapper.redeem(100, alice, outsider), 75);
        vm.prank(bob); assertEq(wrapper.redeem(bob, 100), 75);
        assertEq(wrapper.totalSupply(), 0); assertEq(wrapper.totalBacking(), 0);
    }
    function test4626RoundingAllowanceRecoveryAndZeroBacking() public {
        assertEq(wrapper.asset(), address(token));
        vm.prank(outsider); assertEq(wrapper.maxDeposit(alice), 0);
        vm.prank(alice); assertGt(wrapper.maxMint(alice), 0);
        vm.prank(alice); assertEq(wrapper.deposit(100, alice), 100);
        assertEq(wrapper.previewDeposit(10), 10); assertEq(wrapper.previewMint(10), 10);
        token.seize(address(wrapper), 33);
        assertEq(wrapper.previewWithdraw(1), 2); assertEq(wrapper.previewRedeem(2), 1);
        assertEq(wrapper.convertToShares(1), 1);
        vm.prank(alice); wrapper.approve(outsider, 2);
        vm.prank(outsider); assertEq(wrapper.withdraw(1, bob, alice), 2);
        assertEq(wrapper.allowance(alice, outsider), 0);
        vm.prank(outsider); vm.expectRevert(); wrapper.withdraw(1, bob, alice);
        token.seize(address(wrapper), 66);
        assertEq(wrapper.maxWithdraw(alice), 0);
        vm.prank(alice); assertEq(wrapper.redeem(98, alice, alice), 0);
        token.issue(address(wrapper), 12);
        vm.prank(outsider); assertEq(wrapper.recover(), 12);
        assertEq(wrapper.balanceOf(address(0xfee)), 12); assertEq(wrapper.totalBacking(), 12);
        assertEq(wrapper.recover(), 0);
    }
    function testRejectRebasingAndMissingAcknowledgement() public {
        vm.expectRevert(MintwareRwaWrapper.UnsupportedRebasing.selector);
        new MintwareRwaWrapper(address(token), address(this), bytes4(0), bytes4(0), false,
            MintwareRwaWrapper.Admission(false, address(0xfee), bytes4(0), bytes4(0), bytes4(0)), MintwareRwaWrapper.RedemptionMode.Sync);
        token.setRebasing(true);
        vm.expectRevert(MintwareRwaWrapper.UnsupportedRebasing.selector);
        new MintwareRwaWrapper(address(token), address(this), bytes4(0), bytes4(0), false,
            MintwareRwaWrapper.Admission(true, address(0xfee), bytes4(0), bytes4(0), token.isRebasing.selector), MintwareRwaWrapper.RedemptionMode.Sync);
    }
    function testUnlistedHolderCanRedeemAndCustodyDelistingBlocks() public {
        vm.prank(alice); wrapper.mint(outsider, 100);
        vm.prank(outsider); wrapper.redeem(alice, 50);
        token.delist(address(wrapper));
        vm.prank(outsider); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingIneligible.selector, address(wrapper))); wrapper.redeem(alice, 50);
        vm.prank(alice); assertEq(wrapper.maxDeposit(alice), 0);
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(MintwareRwaWrapper.UnderlyingIneligible.selector, address(wrapper))); wrapper.mint(alice, 1);
    }
    // Equal divisible claims receive exactly equal assets in either order; general integer
    // payouts floor, so indivisible dust belongs to remaining shares (documented bound).
    function testConfiguredTransferPrecheckAndUnderlyingFallback() public {
        for (uint256 i; i < 2; ++i) {
            MintwareRwaWrapper w = new MintwareRwaWrapper(address(token), address(this), bytes4(0), bytes4(0), false,
                MintwareRwaWrapper.Admission(true, address(0xfee), bytes4(0), i == 0 ? token.canTransfer.selector : bytes4(0), bytes4(0)), MintwareRwaWrapper.RedemptionMode.Sync);
            token.setEligible(address(w)); w.proposeAddition(alice); vm.warp(vm.getBlockTimestamp() + 48 hours); w.confirmAddition(alice);
            vm.startPrank(alice); token.approve(address(w), 100); w.deposit(100, outsider); vm.stopPrank();
            vm.prank(outsider);
            if (i == 0) vm.expectRevert(MintwareRwaWrapper.UnderlyingTransferDenied.selector);
            else vm.expectRevert(bytes("custody list"));
            w.redeem(outsider, 100);
            vm.prank(outsider); w.redeem(alice, 100);
        }
    }
    function testFuzzOrderDustBound(uint64 x, uint64 y, uint64 loss) public {
        uint256 a = bound(x, 1, 1e18); uint256 b = bound(y, 1, 1e18);
        vm.prank(alice); wrapper.mint(outsider, a);
        vm.prank(alice); wrapper.mint(bob, b);
        token.seize(address(wrapper), bound(loss, 0, a + b));
        uint256 snapshot = vm.snapshotState();
        vm.prank(outsider); uint256 first = wrapper.redeem(a, alice, outsider);
        vm.prank(bob); wrapper.redeem(b, bob, bob);
        vm.revertToState(snapshot);
        vm.prank(bob); wrapper.redeem(b, bob, bob);
        vm.prank(outsider); uint256 last = wrapper.redeem(a, alice, outsider);
        assertLe(last - first, 1); // Exact equality is impossible for indivisible asset dust.
        assertEq(wrapper.totalBacking(), 0);
    }
    function testFuzzProRataOrder(uint64 raw, uint16 ratio, bool reverse) public {
        uint256 units = bound(raw, 1, 1e18);
        uint256 retained = bound(ratio, 0, 10000);
        vm.prank(alice); wrapper.mint(outsider, units * 10000);
        vm.prank(alice); wrapper.mint(bob, units * 10000);
        token.seize(address(wrapper), 2 * units * (10000 - retained));
        address first = reverse ? outsider : bob;
        address second = reverse ? bob : outsider;
        vm.prank(first); uint256 a = wrapper.redeem(units * 10000, alice, first);
        vm.prank(second); uint256 b = wrapper.redeem(units * 10000, alice, second);
        assertEq(a, units * retained); assertEq(b, a); assertEq(wrapper.totalBacking(), 0);
    }
    function testFuzzBackingAndDonation(uint96 raw, uint96 gift, uint96 burn) public {
        uint256 amount = bound(raw, 1, 1e24);
        token.issue(address(this), gift); token.transfer(address(wrapper), gift);
        vm.prank(alice); wrapper.mint(alice, amount);
        assertEq(wrapper.totalSupply(), amount); assertEq(wrapper.surplus(), gift);
        uint256 redeemed = bound(burn, 0, amount);
        vm.prank(alice); wrapper.redeem(bob, redeemed);
        assertEq(token.balanceOf(address(wrapper)), wrapper.totalSupply() + gift);
        assertEq(token.balanceOf(bob), redeemed);
        vm.prank(alice); wrapper.redeem(alice, amount - redeemed);
        assertEq(wrapper.totalSupply(), 0); assertEq(token.balanceOf(address(wrapper)), gift);
        vm.prank(alice); vm.expectRevert(); wrapper.redeem(alice, 1);
    }
}

contract WrapperHandler is Test {
    WrapperIssuerFixture public token;
    MintwareRwaWrapper public wrapper;
    uint256 public minted;
    uint256 public redeemed;
    uint256 public donated;
    constructor(WrapperIssuerFixture t, MintwareRwaWrapper w) { token = t; wrapper = w; }
    function mint(uint96 amount) external {
        token.issue(address(this), amount); token.approve(address(wrapper), amount);
        wrapper.mint(address(this), amount); minted += amount;
    }
    function redeem(uint96 raw) external {
        uint256 amount = bound(raw, 0, wrapper.balanceOf(address(this)));
        wrapper.redeem(address(this), amount); redeemed += amount;
    }
    function donate(uint96 amount) external {
        token.issue(address(this), amount); token.transfer(address(wrapper), amount); donated += amount;
    }
    function secondary(uint96 raw) external {
        uint256 amount = bound(raw, 0, wrapper.balanceOf(address(this)));
        wrapper.transfer(address(0xbeef), amount);
        vm.prank(address(0xbeef)); wrapper.transfer(address(this), amount);
    }
}
contract MintwareRwaWrapperInvariantTest is Test {
    WrapperIssuerFixture token;
    MintwareRwaWrapper wrapper;
    WrapperHandler handler;
    function setUp() public {
        token = new WrapperIssuerFixture();
        wrapper = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, false, MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), bytes4(0)), MintwareRwaWrapper.RedemptionMode.Sync);
        handler = new WrapperHandler(token, wrapper);
        token.setEligible(address(handler)); token.setEligible(address(wrapper));
        wrapper.proposeAddition(address(handler)); vm.warp(vm.getBlockTimestamp() + 48 hours); wrapper.confirmAddition(address(handler));
        targetContract(address(handler));
        handler.mint(100); handler.redeem(1); handler.donate(10);
    }
    function invariantBackingAndOnlyEqualBurnCanReduceBacking() public view {
        assertGe(token.balanceOf(address(wrapper)), wrapper.totalSupply());
        assertEq(wrapper.totalSupply(), handler.minted() - handler.redeemed());
        assertEq(token.balanceOf(address(wrapper)), handler.minted() + handler.donated() - handler.redeemed());
        assertEq(wrapper.surplus(), handler.donated());
    }
}

/// Stateful loss model: issuer burns are external to wrapper control, never hidden by a revert.
contract WrapperLossHandler is Test {
    WrapperIssuerFixture public token;
    MintwareRwaWrapper public wrapper;
    uint256 public minted;
    uint256 public burned;
    uint256 public paid;
    uint256 public lost;
    constructor(WrapperIssuerFixture t, MintwareRwaWrapper w) { token = t; wrapper = w; }
    function mint(uint96 amount) external {
        if (wrapper.totalBacking() < wrapper.totalSupply()) return;
        token.issue(address(this), amount); token.approve(address(wrapper), amount);
        wrapper.deposit(amount, address(this)); minted += amount;
        assertLe(wrapper.totalSupply(), wrapper.totalBacking());
    }
    function seize(uint96 raw) external {
        uint256 amount = bound(raw, 0, wrapper.totalBacking());
        token.seize(address(wrapper), amount); lost += amount;
    }
    function redeem(uint96 raw) external {
        uint256 shares = bound(raw, 0, wrapper.balanceOf(address(this)));
        uint256 expected = wrapper.previewRedeem(shares);
        uint256 assets = wrapper.redeem(shares, address(this), address(this));
        assertEq(assets, expected); burned += shares; paid += assets;
    }
}
contract MintwareRwaWrapperLossInvariantTest is Test {
    WrapperIssuerFixture token;
    MintwareRwaWrapper wrapper;
    WrapperLossHandler handler;
    function setUp() public {
        token = new WrapperIssuerFixture();
        wrapper = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, false,
            MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), bytes4(0)), MintwareRwaWrapper.RedemptionMode.Sync);
        handler = new WrapperLossHandler(token, wrapper);
        token.setEligible(address(handler)); token.setEligible(address(wrapper));
        wrapper.proposeAddition(address(handler)); vm.warp(vm.getBlockTimestamp() + 48 hours); wrapper.confirmAddition(address(handler));
        targetContract(address(handler));
        handler.mint(1000); handler.seize(200); handler.redeem(100);
    }
    function invariantLossAndRedemptionConservation() public view {
        assertEq(wrapper.totalSupply(), handler.minted() - handler.burned());
        assertEq(wrapper.totalBacking(), handler.minted() - handler.lost() - handler.paid());
        assertEq(wrapper.balanceOf(address(handler)), wrapper.totalSupply());
        assertLe(wrapper.totalBacking(), wrapper.totalSupply());
    }
}
