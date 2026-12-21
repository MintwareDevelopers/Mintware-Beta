// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {IYieldAdapter} from "../../src/vaults/IYieldAdapter.sol";
import {MWTimelockedRiskParams} from "../../src/lib/MWTimelockedRiskParams.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract RefillAdapter is IYieldAdapter {
    using SafeERC20 for MockERC20;
    MockERC20 public immutable token;
    uint256 public liquid = type(uint256).max;
    constructor(MockERC20 t) { token = t; }
    function asset() external view returns (address) { return address(token); }
    function setLiquid(uint256 n) external { liquid = n; }
    // Earn does not invoke the market engine's quantity-exit path.
    function withdrawFraction(uint256, address) external pure returns (uint256, uint256, bool) {
        return (0, 0, false);
    }
    function deposit(uint256 n) external { token.safeTransferFrom(msg.sender, address(this), n); }
    function withdraw(uint256 n) external returns (uint256 got) {
        got = n < liquid ? n : liquid;
        token.safeTransfer(msg.sender, got);
    }
    function totalAssets() external view returns (uint256) { return token.balanceOf(address(this)); }
    function maxWithdrawable() external view returns (uint256) {
        uint256 b = token.balanceOf(address(this)); return b < liquid ? b : liquid;
    }
    function maxSuppliable() external pure returns (uint256) { return type(uint256).max; }
}

abstract contract PaymentGatewayRiskParamsBase is Test {
    uint256 internal unit;
    function _assetDecimals() internal pure virtual returns (uint8);
    MockERC20 internal token;
    RefillAdapter internal adapter;
    MintwareYieldVault internal vault;
    MintwarePaymentGateway internal gateway;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal buffer = makeAddr("buffer");
    address internal nextBuffer = makeAddr("nextBuffer");
    address internal outsider = makeAddr("outsider");
    uint256 internal constant DELAY = 48 hours;

    function setUp() public {
        unit = 10 ** uint256(_assetDecimals());
        token = new MockERC20("Asset", "ASSET", _assetDecimals());
        adapter = new RefillAdapter(token);
        vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        gateway = new MintwarePaymentGateway(address(vault), address(this));
        vault.setGateway(address(gateway));
        token.mint(alice, 10_000 * unit);
        token.mint(bob, 10_000 * unit);
        vm.prank(alice); token.approve(address(vault), type(uint256).max);
        vm.prank(bob); token.approve(address(vault), type(uint256).max);
        vm.prank(alice); vault.deposit(1_000 * unit, alice);
        vm.prank(bob); vault.deposit(1_000 * unit, bob);
        _register(alice, buffer);
        _register(bob, makeAddr("bobBuffer"));
    }

    function _register(address member, address destination) internal {
        vm.prank(member); gateway.proposeBuffer(destination);
        vm.warp(block.timestamp + DELAY);
        vm.prank(member); gateway.acceptBuffer();
    }

    function _refill(address member, uint256 assets, bytes32 id) internal returns (uint256) {
        uint256 shares = vault.previewWithdraw(assets);
        return gateway.refill(id, member, shares);
    }

    function test_relayerOnly_memberOwnShares_andRegisteredDestination() public {
        vm.expectRevert(); vm.prank(outsider); gateway.refill(keccak256("x"), alice, 1);
        vm.expectRevert(MintwarePaymentGateway.NoBuffer.selector);
        gateway.refill(keccak256("unregistered"), outsider, 1);
        uint256 aliceBefore = vault.balanceOf(alice);
        uint256 bobBefore = vault.balanceOf(bob);
        uint256 paid = _refill(alice, 25 * unit, keccak256("own"));
        assertEq(paid, 25 * unit);
        assertEq(token.balanceOf(buffer), 25 * unit);
        assertLt(vault.balanceOf(alice), aliceBefore);
        assertEq(vault.balanceOf(bob), bobBefore);
        _register(outsider, makeAddr("outsiderBuffer"));
        vm.expectRevert(MintwareYieldVault.InsufficientShares.selector);
        gateway.refill(keccak256("overshares"), outsider, 1);
    }

    function test_userAndGlobalCaps_andFixedWindowRollover() public {
        gateway.setUserCap(alice, 100 * unit);
        assertEq(_refill(alice, 70 * unit, keccak256("u1")), 70 * unit);
        uint256 shares = vault.previewWithdraw(31 * unit);
        assertEq(gateway.refill(keccak256("u2"), alice, shares), 30 * unit);
        gateway.setGlobalCap(120 * unit);
        assertEq(_refill(bob, 50 * unit, keccak256("g1")), 20 * unit);
        shares = vault.previewWithdraw(1 * unit);
        vm.expectRevert(MintwarePaymentGateway.RefillLimitExceeded.selector);
        gateway.refill(keccak256("g2"), bob, shares);
        vm.warp(6 days);
        assertEq(_refill(alice, 100 * unit, keccak256("nextday")), 100 * unit);
        assertEq(gateway.userRefilled(alice, block.timestamp / 1 days), 100 * unit);
        assertEq(gateway.globalRefilled(block.timestamp / 1 days), 100 * unit);
    }

    function test_refillIdIsGlobalAndSingleUse() public {
        bytes32 id = keccak256("unique");
        _refill(alice, 10 * unit, id);
        uint256 shares = vault.previewWithdraw(10 * unit);
        vm.expectRevert(MintwarePaymentGateway.RefillAlreadyDone.selector);
        gateway.refill(id, bob, shares);
    }

    function test_destinationProposal_acceptCancelAndRevoke() public {
        vm.prank(alice); gateway.proposeBuffer(nextBuffer);
        vm.expectRevert(MintwarePaymentGateway.DestinationDelayNotElapsed.selector);
        vm.prank(alice); gateway.acceptBuffer();
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice); gateway.acceptBuffer();
        assertEq(gateway.bufferOf(alice), nextBuffer);
        assertEq(vault.destinationOf(alice), nextBuffer);
        vm.prank(alice); gateway.proposeBuffer(buffer);
        vm.prank(alice); gateway.cancelBufferProposal();
        vm.prank(alice); gateway.revokeBuffer();
        assertEq(gateway.bufferOf(alice), address(0));
        uint256 shares = vault.previewWithdraw(1 * unit);
        vm.expectRevert(MintwarePaymentGateway.NoBuffer.selector);
        gateway.refill(keccak256("revoked"), alice, shares);
    }

    function test_pauseStopsOnlyGatewayRefills_memberVaultExitStillWorks() public {
        gateway.pause();
        uint256 shares = vault.previewWithdraw(1 * unit);
        vm.expectRevert(); gateway.refill(keccak256("paused"), alice, shares);
        uint256 exitShares = vault.balanceOf(alice);
        vm.prank(alice); uint256 paid = vault.redeem(exitShares, alice, alice);
        assertGt(paid, 0);
    }

    function test_riskCapIncreaseTimelockedAndDecreaseInstant_cancelable() public {
        gateway.setUserCap(alice, 100 * unit);
        bytes32 userParam = keccak256(abi.encode("MW_USER_REFILL_CAP", alice));
        gateway.setUserCap(alice, 200 * unit);
        (uint256 proposed,, uint256 eta) = gateway.pendingRiskParam(userParam);
        assertEq(proposed, 200 * unit);
        vm.expectRevert(MWTimelockedRiskParams.RiskParamDelayNotElapsed.selector);
        gateway.confirmUserCap(alice);
        gateway.setUserCap(alice, 50 * unit);
        (,, eta) = gateway.pendingRiskParam(userParam);
        assertEq(eta, 0);
        gateway.setGlobalCap(2_000 * unit);
        bytes32 globalParam = keccak256("MW_GLOBAL_REFILL_CAP");
        assertGt(_pendingEta(globalParam), block.timestamp);
        gateway.cancelGlobalCap();
        assertEq(_pendingEta(globalParam), 0);
        gateway.setGlobalCap(2_000 * unit);
        vm.warp(block.timestamp + DELAY);
        gateway.confirmGlobalCap();
        assertEq(gateway.globalCap(), 2_000 * unit);
    }

    function test_illiquidRefillCountsOnlyDeliveredAmount() public {
        adapter.setLiquid(40 * unit);
        assertEq(_refill(alice, 300 * unit, keccak256("partial")), 40 * unit);
        uint256 day = block.timestamp / 1 days;
        assertEq(gateway.userRefilled(alice, day), 40 * unit);
        assertEq(gateway.globalRefilled(day), 40 * unit);
        adapter.setLiquid(type(uint256).max);
        assertEq(_refill(alice, 60 * unit, keccak256("afterpartial")), 60 * unit);
        assertEq(gateway.userRefilled(alice, day), 100 * unit);
    }

    function test_yield_accrued_refill_at_cap_clips_without_reverting() public {
        uint256 cap = 100 * unit + 2;
        token.mint(address(adapter), 3_000_000 * unit); // accrue substantial yield without minting shares
        // Adjacent asset units hit different share-rounding boundaries at each precision.
        for (uint256 i; i < 10 && vault.previewRedeem(vault.previewWithdraw(cap)) <= cap; ++i) ++cap;
        gateway.setUserCap(alice, cap);
        uint256 requested = vault.previewWithdraw(cap);
        assertGt(vault.previewRedeem(requested), cap, "must exercise non-1:1 rounding edge");
        uint256 delivered = gateway.refill(keccak256("yield-cap-edge"), alice, requested);
        assertGt(delivered, 0);
        assertLe(delivered, cap);
    }

    function test_capsUseAssetDecimals_andSnapshotMetadata() public {
        assertEq(gateway.assetDecimals(), _assetDecimals());
        assertEq(vault.decimals(), _assetDecimals() + 3, "share decimals differ from asset decimals");
        assertEq(gateway.DEFAULT_REFILL_CAP(), 1_000 * unit);
        assertEq(gateway.MAX_REFILL_CAP(), 1_000_000 * unit);
        // A metadata change (or later failure) cannot alter either immutable cap.
        vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), abi.encode(uint8(36)));
        assertEq(gateway.assetDecimals(), _assetDecimals());
        assertEq(gateway.DEFAULT_REFILL_CAP(), 1_000 * unit);
        assertEq(gateway.MAX_REFILL_CAP(), 1_000_000 * unit);
        vm.mockCallRevert(address(token), abi.encodeWithSignature("decimals()"), "metadata unavailable");
        gateway.setUserCap(alice, 1_000_000 * unit);
        gateway.setGlobalCap(1_000_000 * unit);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        gateway.confirmUserCap(alice);
        gateway.confirmGlobalCap();
        assertEq(gateway.userCap(alice), 1_000_000 * unit);
        assertEq(gateway.globalCap(), 1_000_000 * unit);
        assertEq(_refill(alice, 1_000 * unit, keccak256("snapshot")), 1_000 * unit);
    }

    function test_defaultCaps_clipSingleRefill_andBlockUntilNextUtcDay() public {
        uint256 day = block.timestamp / 1 days;
        assertEq(gateway.refill(keccak256("default"), alice, type(uint256).max), 1_000 * unit);
        vm.expectRevert(MintwarePaymentGateway.RefillLimitExceeded.selector);
        gateway.refill(keccak256("default-global-full"), bob, 1);
        assertEq(gateway.userRefilled(alice, day), 1_000 * unit);
        assertEq(gateway.globalRefilled(day), 1_000 * unit);
        vm.warp((day + 1) * 1 days);
        assertEq(_refill(bob, 1_000 * unit, keccak256("default-next-day")), 1_000 * unit);
    }

    function test_hardCeiling_andZeroDefault_timelockBoundaries() public {
        uint256 ceiling = 1_000_000 * unit;
        vm.expectRevert(MintwarePaymentGateway.CapTooHigh.selector);
        gateway.setUserCap(alice, ceiling + 1);
        vm.expectRevert(MintwarePaymentGateway.CapTooHigh.selector);
        gateway.setGlobalCap(ceiling + 1);
        gateway.setUserCap(alice, ceiling);
        gateway.setGlobalCap(ceiling);
        uint256 eta = block.timestamp + DELAY;
        vm.warp(eta - 1);
        vm.expectRevert(MWTimelockedRiskParams.RiskParamDelayNotElapsed.selector);
        gateway.confirmUserCap(alice);
        vm.expectRevert(MWTimelockedRiskParams.RiskParamDelayNotElapsed.selector);
        gateway.confirmGlobalCap();
        vm.warp(eta);
        gateway.confirmUserCap(alice);
        gateway.confirmGlobalCap();
        assertEq(gateway.userCap(alice), ceiling);
        assertEq(gateway.globalCap(), ceiling);

        // Zero restores the default: instant from above it, delayed from below it.
        gateway.setUserCap(alice, 0);
        gateway.setGlobalCap(0);
        assertEq(gateway.userCap(alice), 0);
        assertEq(gateway.globalCap(), 0);
        gateway.setUserCap(alice, 100 * unit);
        gateway.setGlobalCap(100 * unit);
        gateway.setUserCap(alice, 0);
        gateway.setGlobalCap(0);
        assertEq(gateway.userCap(alice), 100 * unit);
        assertEq(gateway.globalCap(), 100 * unit);
        eta = vm.getBlockTimestamp() + DELAY;
        vm.warp(eta - 1);
        vm.expectRevert(MWTimelockedRiskParams.RiskParamDelayNotElapsed.selector);
        gateway.confirmUserCap(alice);
        vm.expectRevert(MWTimelockedRiskParams.RiskParamDelayNotElapsed.selector);
        gateway.confirmGlobalCap();
        vm.warp(eta);
        gateway.confirmUserCap(alice);
        gateway.confirmGlobalCap();
        assertEq(gateway.userCap(alice), 0);
        assertEq(gateway.globalCap(), 0);
        assertEq(gateway.refill(keccak256("restored-default"), alice, type(uint256).max), 1_000 * unit);
    }

    function testFuzz_refillsRespectBothRemainingCaps(uint256 userRaw, uint256 globalRaw, uint256 usedRaw) public {
        uint256 userLimit = bound(userRaw, 1, 1_000 * unit);
        uint256 globalLimit = bound(globalRaw, 1, 1_000 * unit);
        uint256 used = bound(usedRaw, 0, globalLimit - 1);
        gateway.setUserCap(alice, userLimit);
        gateway.setGlobalCap(globalLimit);
        if (used != 0) assertEq(_refill(bob, used, keccak256("prior-user")), used);
        uint256 expected = userLimit < globalLimit - used ? userLimit : globalLimit - used;
        assertEq(gateway.refill(keccak256("clipped"), alice, type(uint256).max), expected);
        uint256 day = block.timestamp / 1 days;
        assertEq(gateway.userRefilled(alice, day), expected);
        assertEq(gateway.globalRefilled(day), used + expected);
        assertEq(token.balanceOf(buffer), expected);
        vm.expectRevert(MintwarePaymentGateway.RefillLimitExceeded.selector);
        gateway.refill(keccak256("exhausted"), alice, 1);
        assertFalse(gateway.refillDone(keccak256("exhausted")));
    }

    function testFuzz_capChanges_delayOnlyEffectiveIncreases(uint256 currentRaw, uint256 nextRaw) public {
        uint256 current = bound(currentRaw, 1, 1_000_000 * unit);
        uint256 next = bound(nextRaw, 0, 1_000_000 * unit);
        gateway.setUserCap(alice, current);
        gateway.setGlobalCap(current);
        if (current > 1_000 * unit) {
            vm.warp(vm.getBlockTimestamp() + DELAY);
            gateway.confirmUserCap(alice);
            gateway.confirmGlobalCap();
        }
        gateway.setUserCap(alice, next);
        gateway.setGlobalCap(next);
        uint256 effectiveNext = next == 0 ? 1_000 * unit : next;
        if (effectiveNext > current) {
            assertEq(gateway.userCap(alice), current);
            assertEq(gateway.globalCap(), current);
            uint256 eta = vm.getBlockTimestamp() + DELAY;
            vm.warp(eta - 1);
            vm.expectRevert(MWTimelockedRiskParams.RiskParamDelayNotElapsed.selector);
            gateway.confirmUserCap(alice);
            vm.expectRevert(MWTimelockedRiskParams.RiskParamDelayNotElapsed.selector);
            gateway.confirmGlobalCap();
            vm.warp(eta);
            gateway.confirmUserCap(alice);
            gateway.confirmGlobalCap();
        }
        assertEq(gateway.userCap(alice), next);
        assertEq(gateway.globalCap(), next);
        assertEq(_pendingEta(keccak256(abi.encode("MW_USER_REFILL_CAP", alice))), 0);
        assertEq(_pendingEta(keccak256("MW_GLOBAL_REFILL_CAP")), 0);
    }

    function _pendingEta(bytes32 param) internal view returns (uint256 eta) {
        (,, eta) = gateway.pendingRiskParam(param);
    }
}

contract MintwarePaymentGatewayRiskParamsTest is PaymentGatewayRiskParamsBase {
    function _assetDecimals() internal pure override returns (uint8) { return 6; }
}

contract PaymentGatewayRiskParams8DecimalsTest is PaymentGatewayRiskParamsBase {
    function _assetDecimals() internal pure override returns (uint8) { return 8; }
}

contract PaymentGatewayRiskParams18DecimalsTest is PaymentGatewayRiskParamsBase {
    function _assetDecimals() internal pure override returns (uint8) { return 18; }
}
