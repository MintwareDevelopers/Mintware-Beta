// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IYieldAdapter} from "../../src/vaults/IYieldAdapter.sol";
import {OpeningFixture} from "./MarketOpening.t.sol";

abstract contract OpeningQuantityExitBase is OpeningFixture {
    function testFuzz_quantity_exit_checkpoints_opening_shares(uint96 seed) public {
        _openWith(40_000e6, 40_000e6);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 100e6);
        uint256 balance = engine.balanceOf(alice);
        uint256 shares = bound(seed, 1e12, balance);
        uint256 supply = engine.totalSupply();
        uint128 liquidity = engine.positionLiquidity();
        uint256 f = Math.mulDiv(shares, 1e18, supply);
        vm.mockCallRevert(address(a0), abi.encodeCall(IYieldAdapter.totalAssets, ()), "unreadable NAV");
        vm.mockCallRevert(address(hook), abi.encodeWithSignature("latestMark()"), "unavailable mark");
        opening.pauseEngine();
        vm.prank(alice);
        (uint256 burned,,) = engine.withdraw(shares, alice, 0, 0);
        assertEq(burned, shares); assertEq(engine.balanceOf(alice), balance - shares);
        assertEq(engine.totalSupply(), supply - shares);
        assertEq(engine.positionLiquidity(), liquidity - Math.mulDiv(liquidity, f, 1e18));
        assertEq(engine.balanceOf(team), 0); // team still locked in opening custody
    }
}
contract OpeningQuantityExitQuote0Test is OpeningQuantityExitBase {
    function quoteFirst() internal pure override returns (bool) { return true; }
}
contract OpeningQuantityExitQuote1Test is OpeningQuantityExitBase {
    function quoteFirst() internal pure override returns (bool) { return false; }
}
