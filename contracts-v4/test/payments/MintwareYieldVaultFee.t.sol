// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareYieldVaultTest} from "./MintwareYieldVault.t.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";

contract MintwareYieldVaultFeeTest is MintwareYieldVaultTest {
    MintwareMarketPolicy policy;
    address recipient = address(0xFEE);
    function setUp() public override {
        super.setUp();
        policy = new MintwareMarketPolicy(address(this));
        vault.setFeePolicy(policy);
        policy.configure(address(vault),0,1500,0);
        policy.configure(address(vault),1,uint160(recipient),0);
        vm.warp(block.timestamp+48 hours);
        policy.configure(address(vault),0,0,1);
        policy.configure(address(vault),1,0,1);
    }
    function test_fee_gain_loss_recovery_new_high() public {
        _deposit(alice,1000e6);
        token.mint(address(adapter),100e6);
        uint256 preview=vault.previewRedeem(vault.balanceOf(alice));
        vault.accrue();
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(recipient)),15e6,2);
        assertEq(vault.previewRedeem(vault.balanceOf(alice)),preview);
        uint256 feeShares=vault.feeSharesMinted();
        uint256 hwm=vault.highWaterMark();
        vm.prank(address(adapter)); token.transfer(address(0xdead),100e6);
        vault.accrue(); assertEq(vault.feeSharesMinted(),feeShares);
        token.mint(address(adapter),100e6); vault.accrue();
        assertEq(vault.feeSharesMinted(),feeShares); assertEq(vault.highWaterMark(),hwm);
        token.mint(address(adapter),100e6); vault.accrue();
        assertGt(vault.feeSharesMinted(),feeShares);
    }
    function test_fee_entry_exit_previews_and_principal() public {
        _deposit(alice,1000e6);
        token.mint(address(adapter),100e6);
        uint256 predicted=vault.previewDeposit(1000e6);
        assertEq(_deposit(bob,1000e6),predicted);
        uint256 fees=vault.feeSharesMinted();
        uint256 shares=vault.previewWithdraw(100e6);
        vm.prank(bob); assertEq(vault.withdraw(100e6,bob,bob),shares);
        vault.accrue(); assertEq(vault.feeSharesMinted(),fees);
        assertGe(vault.previewRedeem(vault.balanceOf(alice)),1000e6);
    }
    function test_fee_ceiling_rotation_and_gateway_policy_failure() public {
        vm.expectRevert(MintwareMarketPolicy.InvalidSetting.selector);
        policy.configure(address(vault),0,2001,0);
        _deposit(alice,1000e6); token.mint(address(adapter),100e6); vault.accrue();
        address next=address(0xFEE2);
        policy.configure(address(vault),1,uint160(next),0);
        vm.expectRevert(); policy.configure(address(vault),1,0,1);
        vm.warp(block.timestamp+48 hours); policy.configure(address(vault),1,0,1);
        token.mint(address(adapter),100e6); vault.accrue();
        assertGt(vault.balanceOf(next),0);
        gateway.destination(vault,alice,destination);
        // Missing, malformed and gas-exhausting policy responses must not stop refills.
        bytes[3] memory hostile=[bytes(hex"60006000fd"),bytes(hex"600160005360016000f3"),bytes(hex"5b600056")];
        for (uint256 i;i<hostile.length;++i) {
            token.mint(address(adapter),10e6); vm.etch(address(policy),hostile[i]);
            assertGt(gateway.redeem(vault,alice,vault.balanceOf(alice)/10),0);
        }
    }
    function testFuzz_fee_conservation_no_principal_charge(uint96 raw) public {
        uint256 gain=bound(raw,0,1000e6);
        _deposit(alice,1000e6); token.mint(address(adapter),gain); vault.accrue();
        uint256 user=vault.previewRedeem(vault.balanceOf(alice));
        uint256 fee=vault.previewRedeem(vault.balanceOf(recipient));
        assertGe(user,1000e6);
        assertLe(fee,gain*1500/10000);
        assertApproxEqAbs(user+fee,vault.totalAssets(),4);
    }
}
