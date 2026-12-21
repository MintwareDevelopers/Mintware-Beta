// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MintwareERC4626YieldAdapter} from "../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockRebasingAToken, MockStaticAToken4626} from "./mocks/MockStaticAToken4626.sol";

contract MintwareERC4626StaticATokenTest is Test {
    MockERC20 internal usdc;
    MockRebasingAToken internal aToken;
    MockStaticAToken4626 internal source;
    MintwareERC4626YieldAdapter internal adapter;

    function _setup(uint256 feeBps) internal {
        usdc = new MockERC20("USDC", "USDC", 6);
        aToken = new MockRebasingAToken(usdc);
        source = new MockStaticAToken4626(aToken, feeBps);
        adapter = new MintwareERC4626YieldAdapter(address(usdc), address(source), address(this), address(this));
        usdc.mint(address(this), 1e18);
        usdc.approve(address(adapter), type(uint256).max);
    }

    function test_rebaseRaisesNAVWithoutMintingWrapperShares() public {
        _setup(0);
        adapter.deposit(100_000e6);
        uint256 shares = source.balanceOf(address(adapter));
        uint256 scaled = aToken.scaledBalanceOf(address(source));
        aToken.accrue(1000);
        assertEq(source.asset(), address(usdc));
        assertEq(usdc.balanceOf(address(source)), 0, "wrapper holds receipts, not idle USDC");
        assertEq(aToken.scaledBalanceOf(address(source)), scaled);
        assertEq(source.balanceOf(address(adapter)), shares);
        assertEq(aToken.balanceOf(address(source)), 110_000e6);
        assertApproxEqAbs(adapter.totalAssets(), 110_000e6, 1);
        _exitAll();
    }

    function test_feeNetExitAfterRebase() public {
        _setup(100);
        adapter.deposit(100_000e6);
        aToken.accrue(1000);
        assertApproxEqAbs(adapter.totalAssets(), 108_900e6, 1);
        assertLt(adapter.totalAssets(), source.convertToAssets(source.balanceOf(address(adapter))));
        _exitAll();
        assertApproxEqAbs(usdc.balanceOf(source.FEE_SINK()), 1_100e6, 1);
    }

    function test_illiquidWrapperPreservesClaimThenAllowsExit() public {
        _setup(100);
        adapter.deposit(100_000e6);
        aToken.accrue(1000);
        uint256 nav = adapter.totalAssets();
        source.setIlliquid(true);
        assertEq(adapter.withdraw(type(uint256).max), 0);
        assertEq(adapter.totalAssets(), nav);
        source.setIlliquid(false);
        _exitAll();
    }

    /// Money rule: rebase yield belongs to static shareholders; NAV and exits are fee-net and funded.
    function testFuzz_rebaseFeeNetRoundTrip(uint256 principal, uint256 gainBps, uint256 feeBps) public {
        principal = bound(principal, 1e6, 1e15);
        gainBps = bound(gainBps, 1, 10_000);
        feeBps = bound(feeBps, 0, 2000);
        _setup(feeBps);
        adapter.deposit(principal);
        uint256 shares = source.balanceOf(address(adapter));
        aToken.accrue(gainBps);
        assertEq(source.balanceOf(address(adapter)), shares);
        uint256 gross = principal * (10_000 + gainBps) / 10_000;
        uint256 expectedNet = gross - gross * feeBps / 10_000;
        assertApproxEqAbs(adapter.totalAssets(), expectedNet, 3);
        uint256 paid = _exitAll();
        assertLe(paid + usdc.balanceOf(source.FEE_SINK()), gross);
        assertApproxEqAbs(paid + usdc.balanceOf(source.FEE_SINK()), gross, 3);
    }

    /// A fee-paying partial exit must not consume the other adapter's rebasing claim.
    function testFuzz_partialExitPreservesOtherHolder(uint256 principal, uint256 gainBps, uint256 feeBps) public {
        principal = bound(principal, 1e6, 1e15);
        gainBps = bound(gainBps, 1, 10_000);
        feeBps = bound(feeBps, 0, 2000);
        _setup(feeBps);
        MintwareERC4626YieldAdapter other =
            new MintwareERC4626YieldAdapter(address(usdc), address(source), address(this), address(this));
        usdc.approve(address(other), type(uint256).max);
        adapter.deposit(principal);
        other.deposit(principal);
        aToken.accrue(gainBps);
        uint256 otherNav = other.totalAssets();
        uint256 wanted = adapter.totalAssets() / 2;
        uint256 beforeBalance = usdc.balanceOf(address(this));
        uint256 paid = adapter.withdraw(wanted);
        assertEq(usdc.balanceOf(address(this)) - beforeBalance, paid);
        assertApproxEqAbs(paid, wanted, 3, "only share conversion rounding");
        assertApproxEqAbs(other.totalAssets(), otherNav, 3, "other holder bears no exit fee");
        _exitAll();
        assertApproxEqAbs(other.withdraw(type(uint256).max), otherNav, 3);
        assertLe(other.totalAssets(), 3);
    }

    function _exitAll() internal returns (uint256 paid) {
        uint256 nav = adapter.totalAssets();
        assertEq(adapter.maxWithdrawable(), nav);
        uint256 beforeBalance = usdc.balanceOf(address(this));
        paid = adapter.withdraw(type(uint256).max);
        assertEq(usdc.balanceOf(address(this)) - beforeBalance, paid);
        assertEq(paid, nav, "full exit pays the fee-net claim");
        assertLe(adapter.totalAssets(), 2, "at most rounding dust remains");
    }
}
