// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { Test } from "forge-std/Test.sol";
import { NewLivePriceMarket } from "../../script/agentic/NewLivePriceMarket.s.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

contract AgenticFaucetSeedTest is Test {
    NewLivePriceMarket script;
    function setUp() public { script = new NewLivePriceMarket(); }

    function testDefaultBudgetAndMatchingWeth() public view {
        (uint128 depth, uint256 usdc, uint256 weth) = script.seedAmounts(TickMath.getSqrtPriceAtTick(203340), 203340, 60, 420, 20e6, 1200);
        assertGt(depth, 0);
        assertLe(usdc, 20e6);
        assertGe(usdc, 20e6 - 1);
        assertGt(weth, 0.01 ether);
        assertLt(weth, 0.03 ether);
    }

    function testSizingScalesAndWidthChangesDepth() public view {
        uint160 price = TickMath.getSqrtPriceAtTick(203340);
        (uint128 small,,) = script.seedAmounts(price, 203340, 60, 420, 1e6, 1200);
        (uint128 large,,) = script.seedAmounts(price, 203340, 60, 420, 20e6, 1200);
        (uint128 wide,,) = script.seedAmounts(price, 203340, 60, 420, 20e6, 2400);
        assertApproxEqAbs(uint256(small) * 20, large, 20);
        assertLt(wide, large);
    }

    function testRefusesBelowFloorAndInvalidWidths() public {
        uint160 price = TickMath.getSqrtPriceAtTick(203340);
        vm.expectRevert("seed budget: 1..100000 USDC");
        script.seedAmounts(price, 203340, 60, 420, 999999, 1200);
        vm.expectRevert("seed width must match spacing");
        script.seedAmounts(price, 203340, 60, 420, 20e6, 1201);
        vm.expectRevert("seed width bounds");
        script.seedAmounts(price, 203340, 60, 420, 20e6, 600);
        vm.expectRevert("seed width bounds");
        script.seedAmounts(price, 203340, 60, 420, 20e6, 12060);
    }
}
