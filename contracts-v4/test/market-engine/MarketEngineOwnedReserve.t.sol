// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {OwnedPoolEngineFixture} from "../rwa/OwnedPoolEngine.t.sol";
import {MintwareMarketEngineCore as Core} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareOwnedPoolMarketEngine as Owned} from "../../src/vaults/MintwareOwnedPoolMarketEngine.sol";
import {PermissionFlags} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/libraries/PermissionFlags.sol";

abstract contract OwnedReserveTest is OwnedPoolEngineFixture {
    function test_reserve_caps_underlying_quote_units_permissions_and_exits() public {
        marketPolicy.configure(address(engine),7,uint160(bob),0);
        marketPolicy.configure(address(engine),8,5000,0);
        marketPolicy.configure(address(engine),9,50e6,0);
        vm.warp(block.timestamp + 48 hours);
        for(uint8 i=7;i<10;++i) marketPolicy.configure(address(engine),i,0,1);
        _deposit(alice,0,100e6);
        vm.expectRevert(Owned.LiquidityNotAllowed.selector); _deposit(bob,0,50e6);
        checker.set(bob,address(property),PermissionFlags.LIQUIDITY_ALLOWED);
        _deposit(bob,0,50e6);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob,0,1);
        // Increase other capital: ratio now has room, but the absolute cap still binds.
        _deposit(alice,0,100e6);
        vm.expectRevert(Core.ReserveCapExceeded.selector); _deposit(bob,0,1);
        vm.prank(alice); vm.expectRevert(Owned.SharesNonTransferable.selector); engine.transfer(bob,1);
        vm.prank(alice); engine.approve(bob,1);
        vm.prank(bob); vm.expectRevert(Owned.SharesNonTransferable.selector); engine.transferFrom(alice,bob,1);
        // Neither the reserve policy nor owned-engine entry permissions gate burns.
        vm.etch(address(marketPolicy),hex"60006000fd");
        checker.setUnavailable(true);
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,) = engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);
        shares = engine.balanceOf(bob);
        vm.prank(bob); (burned,,) = engine.withdraw(shares,bob,0,0);
        assertEq(burned,shares); assertEq(engine.totalSupply(),0);
    }
}
contract OwnedReserveProperty0Test is OwnedReserveTest {
    function propertyFirst() internal pure override returns(bool) { return true; }
}
contract OwnedReserveProperty1Test is OwnedReserveTest {
    function propertyFirst() internal pure override returns(bool) { return false; }
}
