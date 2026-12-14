// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {OwnedPoolEngineFixture} from "../rwa/OwnedPoolEngine.t.sol";
import {MintwareMarketLifecycleModule as Module} from "../../src/vaults/MintwareMarketLifecycleModule.sol";

abstract contract OwnedKeeperTest is OwnedPoolEngineFixture {
    function _configure(uint8 param, uint256 value, uint8 op) internal {
        if (param == 0) Module(address(engine)).keeperConfigure(param, value, op);
        else marketPolicy.configure(address(engine), param + 1, value, op);
    }

    function test_owned_fee_underlying_order_and_exit() public {
        marketPolicy.configure(address(engine),0,1000,0);
        marketPolicy.configure(address(engine),1,uint160(bob),0);
        vm.warp(block.timestamp+48 hours);
        marketPolicy.configure(address(engine),0,0,1); marketPolicy.configure(address(engine),1,0,1);
        _seed(); _trade(bob,false,100e6); _trade(bob,true,1e18);
        (uint256 a,uint256 b)=engine.harvest();
        assertGt(a,0); assertGt(b,0);
        assertEq(engine.feesOwed0(),a/10); assertEq(engine.feesOwed1(),b/10);
        uint256 before0=engine.token0().balanceOf(bob); uint256 before1=engine.token1().balanceOf(bob);
        vm.prank(alice); engine.claimFees();
        assertEq(engine.token0().balanceOf(bob)-before0,a/10);
        assertEq(engine.token1().balanceOf(bob)-before1,b/10);
        uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares); _assertCustody(1);
    }

    function test_owned_adapter_yield_fee_uses_underlying_units() public {
        marketPolicy.configure(address(engine),0,1000,0);
        marketPolicy.configure(address(engine),1,uint160(bob),0);
        vm.warp(block.timestamp+48 hours);
        marketPolicy.configure(address(engine),0,0,1); marketPolicy.configure(address(engine),1,0,1);
        _deposit(alice,100e18,100e6);
        property.mint(propertyFirst()?address(idle0):address(idle1),10e18);
        usdc.mint(propertyFirst()?address(idle1):address(idle0),10e6);
        engine.harvest();
        assertEq(engine.feesOwed0(),propertyFirst()?1e18:1e6);
        assertEq(engine.feesOwed1(),propertyFirst()?1e6:1e18);
        uint256 nav=engine.totalNav(); engine.claimFees(); assertEq(engine.totalNav(),nav);
        uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares); _assertCustody(1);
    }

    function test_keeperUnderlyingDecimalsAndPermissions() public {
        Module k=Module(address(engine));
        address bot=address(0xB07);
        _configure(0,uint160(bot),0);
        _configure(1,100_000e6,0); _configure(2,200_000e6,0);
        _configure(5,2000,0);
        vm.warp(block.timestamp+48 hours);
        _configure(0,0,1); _configure(1,0,1); _configure(2,0,1);
        _deposit(alice,1000e18,100_000e6);
        uint256 a=propertyFirst()?100e18:10_000e6;
        uint256 b=propertyFirst()?10_000e6:100e18;
        uint256 before=engine.totalNav();
        vm.prank(bot); k.keeperDeployLiquidity(a,b,false,0,0,0,1,bytes32(0),bytes32(0));
        assertGt(engine.positionLiquidity(),0);
        assertApproxEqAbs(engine.totalNav(),before,2);
        assertLe(address(engine).code.length,24576);
        // The owned engine's no-swap restriction remains authoritative through the keeper path.
        vm.warp(block.timestamp+60);
        vm.expectRevert(); vm.prank(bot);
        k.keeperDeployLiquidity(a,b,false,1e6,1, type(uint160).max-1,1,bytes32(0),bytes32(0));
        _configure(0,0,0);
        uint256 shares=engine.balanceOf(alice)/2;
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);
        _assertCustody(1);
    }
}
contract OwnedKeeperProperty0Test is OwnedKeeperTest {
    function propertyFirst() internal pure override returns(bool) {return true;}
}
contract OwnedKeeperProperty1Test is OwnedKeeperTest {
    function propertyFirst() internal pure override returns(bool) {return false;}
}
