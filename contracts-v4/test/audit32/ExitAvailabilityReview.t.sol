// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MarketEngineFixture} from "../market-engine/MarketEngineCore.t.sol";

/// @notice Evidence of documented external-dependency limits, not an availability guarantee.
contract ExitAvailabilityReview is MarketEngineFixture {
    function test_audit_unreadable_adapter_NAV_pays_quantity_and_burns_request() public {
        _deposit(alice, 100e18, 100e18);
        uint256 shares = engine.balanceOf(alice);
        vm.mockCallRevert(address(adapter0), abi.encodeWithSignature("totalAssets()"), bytes("NAV unavailable"));
        uint256 before0 = token0.balanceOf(alice);
        uint256 before1 = token1.balanceOf(alice);
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, alice, 0, 0);
        assertEq(burned, shares);
        assertEq(engine.balanceOf(alice), 0);
        assertEq(out0, 100e18); assertEq(out1, 100e18);
        assertEq(token0.balanceOf(alice) - before0, out0);
        assertEq(token1.balanceOf(alice) - before1, out1);
    }

    function test_audit_failed_fee_collection_blocks_exit_before_isolated_removal() public {
        _deposit(alice, 100e18, 100e18);
        _deployBand();
        uint256 shares = engine.balanceOf(alice);
        // Trusted manager dependency failure: all unlocks fail, including the mandatory fee collection.
        // This does not assert a malicious user can force the production manager into this state.
        vm.mockCallRevert(address(engine.poolManager()), abi.encodeWithSignature("unlock(bytes)"), bytes("manager unavailable"));
        vm.prank(alice);
        vm.expectRevert();
        engine.withdraw(shares, alice, 0, 0);
        assertEq(engine.balanceOf(alice), shares);
    }
}
