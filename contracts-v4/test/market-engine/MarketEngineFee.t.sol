// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MarketEngineFixture} from "./MarketEngineCore.t.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";

contract RevertingFeeRecipient { receive() external payable { revert(); } fallback() external { revert(); } }
contract MarketEngineFeeTest is MarketEngineFixture {
    address feeRecipient = address(0xFEE);
    function _terms(uint256 bps, address recipient) internal {
        marketPolicy.configure(address(engine),0,bps,0);
        marketPolicy.configure(address(engine),1,uint160(recipient),0);
        vm.warp(block.timestamp+48 hours);
        if (bps != 0) marketPolicy.configure(address(engine),0,0,1);
        marketPolicy.configure(address(engine),1,0,1);
        mark.set(1e18,uint64(block.timestamp));
    }
    function _seed(uint256 bps) internal {
        _terms(bps,feeRecipient);
        _deposit(alice,100e18,100e18); _deployBand();
        _trade(true,100e18); _trade(false,100e18); _markAtSpot();
    }
    function _checkRate(uint256 bps) internal {
        _seed(bps);
        uint256 beforeNav=engine.totalNav();
        uint256 raw0=token0.balanceOf(address(engine));
        uint256 raw1=token1.balanceOf(address(engine));
        (uint256 gross0,uint256 gross1)=engine.harvest();
        assertGt(gross0+gross1,0);
        assertEq(token0.balanceOf(address(engine))-raw0,gross0);
        assertEq(token1.balanceOf(address(engine))-raw1,gross1);
        uint256 owed0=engine.feesOwed0(); uint256 owed1=engine.feesOwed1();
        assertEq(owed0,gross0*bps/10000); assertEq(owed1,gross1*bps/10000);
        (uint256 price,)=mark.latestMark();
        assertApproxEqAbs(engine.totalNav()-beforeNav,gross0-owed0+(gross1-owed1)*price/1e18,2);
        uint256 nav=engine.totalNav();
        vm.prank(bob); engine.claimFees();
        assertEq(token0.balanceOf(feeRecipient),owed0); assertEq(token1.balanceOf(feeRecipient),owed1);
        assertEq(engine.feesOwed0()+engine.feesOwed1(),0); assertEq(engine.totalNav(),nav);
        engine.claimFees(); assertEq(engine.totalNav(),nav);
    }
    function test_fee_zero() public { _checkRate(0); }
    function test_fee_ten_percent() public { _checkRate(1000); }
    function test_fee_ceiling() public { _checkRate(2000); }
    function testFuzz_fee_fraction(uint16 raw) public { _checkRate(bound(raw,0,2000)); }
    function test_fee_collected_adapter_yield_never_idle_donations() public {
        _terms(1000,feeRecipient); _deposit(alice,100e18,100e18);
        token0.mint(address(engine),17e18); adapter1.accrue(19e18);
        uint256 nav=engine.totalNav(); engine.harvest();
        assertEq(engine.feesOwed0(),0); assertEq(engine.feesOwed1(),19e17); assertEq(engine.totalNav(),nav-19e17);
    }
    function test_adapter_hwm_loss_recovery_new_gain_and_principal_moves() public {
        _terms(1000,feeRecipient); _deposit(alice,100e18,100e18);
        adapter0.accrue(10e18); engine.harvest();
        assertEq(engine.feesOwed0(),1e18);
        vm.prank(address(adapter0)); token0.transfer(address(0xdead),20e18);
        engine.harvest(); assertEq(engine.feesOwed0(),1e18);
        adapter0.accrue(20e18); engine.harvest(); assertEq(engine.feesOwed0(),1e18);
        adapter0.accrue(5e18); engine.harvest(); assertEq(engine.feesOwed0(),15e17);
        engine.recallIdle(50e18,0); engine.allocateIdle(50e18,0);
        engine.harvest(); assertEq(engine.feesOwed0(),15e17);
        uint256 nav=engine.totalNav();
        engine.claimFees(); assertEq(engine.totalNav(),nav);
        uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);
    }
    function test_adapter_frozen_yield_retains_existing_pro_rata_partial_exit() public {
        _terms(1000,feeRecipient); _deposit(alice,100e18,100e18);
        adapter0.accrue(10e18); adapter0.setWithdrawableCap(0);
        token0.mint(address(engine),10e18); // cash funds the illiquid leg of a partial exit
        engine.harvest(); assertEq(engine.feesOwed0(),0);
        uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,uint256 got1)=engine.withdraw(shares,alice,0,0);
        assertGt(burned,0); assertGt(got1,0); assertLt(burned,shares);
    }
    function test_adapter_allocate_boundary_realises_gain() public {
        _terms(1000,feeRecipient); _deposit(alice,100e18,100e18);
        token0.mint(address(engine),10e18); adapter0.accrue(10e18);
        engine.allocateIdle(10e18,0);
        assertEq(engine.feesOwed0(),1e18);
        engine.harvest(); assertEq(engine.feesOwed0(),1e18);
    }
    function test_fee_policy_fail_open_above_ceiling_revert_malformed_gas() public {
        _seed(1000);
        bytes memory input=abi.encodeCall(MintwareMarketPolicy.feeTerms,(address(engine)));
        vm.mockCall(address(marketPolicy),input,abi.encode(uint256(2001),feeRecipient));
        engine.harvest(); assertEq(engine.feesOwed0()+engine.feesOwed1(),0);
        vm.clearMockedCalls();
        bytes[4] memory hostile=[bytes(hex"60006000fd"),bytes(hex"600160005360016000f3"),bytes(hex"5b600056"),bytes(hex"6000600052600160205260406000f3")];
        // Last response is a valid zero fee; all others are unavailable/malformed/gas exhaustion.
        for(uint256 i;i<hostile.length;++i) {
            _trade(true,1e18); vm.etch(address(marketPolicy),hostile[i]);
            engine.harvest();
            assertEq(engine.feesOwed0()+engine.feesOwed1(),0);
            uint256 shares=engine.balanceOf(alice)/10;
            vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0);
            assertEq(burned,shares);
        }
    }
    function test_fee_claim_current_recipient_and_exit_when_transfer_reverts() public {
        _seed(1000); engine.harvest();
        address next=address(new RevertingFeeRecipient());
        marketPolicy.configure(address(engine),1,uint160(next),0);
        vm.warp(block.timestamp+48 hours); marketPolicy.configure(address(engine),1,0,1);
        token0.freezeRecipient(next);
        uint256 owed0=engine.feesOwed0(); uint256 owed1=engine.feesOwed1();
        vm.expectRevert(); engine.claimFees();
        assertEq(engine.feesOwed0(),owed0); assertEq(engine.feesOwed1(),owed1);
        uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);
        assertGe(token0.balanceOf(address(engine)),owed0); assertGe(token1.balanceOf(address(engine)),owed1);
        token0.freezeRecipient(address(0)); engine.claimFees();
        assertEq(token0.balanceOf(next),owed0); assertEq(token1.balanceOf(next),owed1);
        assertEq(token0.balanceOf(feeRecipient)+token1.balanceOf(feeRecipient),0);
    }
    function test_fee_reserve_cannot_be_allocated_and_internal_module_selectors_refused() public {
        _seed(1000); engine.harvest(); engine.recallIdle(type(uint256).max,type(uint256).max);
        uint256 allCash=token0.balanceOf(address(engine));
        vm.expectRevert(MintwareMarketEngineCore.InvalidAdapter.selector);
        engine.allocateIdle(allCash,0);
        (bool ok,)=address(engine).call(abi.encodeWithSelector(MintwareMarketLifecycleModule.adapterMove.selector));
        assertFalse(ok);
        (ok,)=address(engine).call(abi.encodeWithSelector(MintwareMarketLifecycleModule.feeTerms.selector));
        assertFalse(ok);
    }
    function test_adapter_loss_withdrawal_and_new_principal_preserve_hwm() public {
        _terms(1000,feeRecipient); _deposit(alice,100e18,0);
        vm.prank(address(adapter0)); token0.transfer(address(0xdead),20e18);
        engine.recallIdle(40e18,0); // retire half the remaining position and half its loss history
        _deposit(bob,50e18,0);
        adapter0.accrue(10e18); engine.harvest();
        assertEq(engine.feesOwed0(),0); // recovery of the retained 10-token loss
        adapter0.accrue(10e18); engine.harvest();
        assertEq(engine.feesOwed0(),1e18);
    }
    function test_adapter_fee_ceiling_and_failed_policy_do_not_retrocharge() public {
        _terms(1000,feeRecipient); _deposit(alice,100e18,0);
        adapter0.accrue(10e18);
        bytes memory input=abi.encodeCall(MintwareMarketPolicy.feeTerms,(address(engine)));
        vm.mockCall(address(marketPolicy),input,abi.encode(uint256(2001),feeRecipient));
        engine.harvest(); assertEq(engine.feesOwed0(),0);
        vm.clearMockedCalls();
        engine.harvest(); assertEq(engine.feesOwed0(),0);
        adapter0.accrue(10e18); engine.harvest();
        assertEq(engine.feesOwed0(),1e18);
        bytes memory code=address(marketPolicy).code;
        vm.etch(address(marketPolicy),hex"60006000fd");
        adapter0.accrue(10e18);
        uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares); assertEq(engine.feesOwed0(),1e18);
        vm.etch(address(marketPolicy),code);
    }

    function test_adapter_partial_harvest_does_not_charge_new_depositor_old_yield() public {
        _terms(1000,feeRecipient); _deposit(alice,100e18,0);
        adapter0.accrue(10e18); adapter0.setWithdrawableCap(1e18);
        uint256 shares=_deposit(bob,10e18,0);
        // Mint rounding may cost one share plus a raw NAV floor, not an existing holder's fee.
        assertApproxEqAbs(engine.totalNav()*shares/engine.totalSupply(),10e18,2);
    }

}
