// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MarketEngineFixture} from "./MarketEngineCore.t.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";

/// @notice T9 E3 regression: quote round trips must not gain even one atomic unit at spot.
contract MarketEngineSpotRoundingTest is MarketEngineFixture {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    function test_E3_quote_round_trip_does_not_gain_at_pool_spot() public {
        _deposit(alice, 10_000e18, 10_000e18);
        _deployBand();
        token0.approve(address(swapRouter), type(uint256).max);
        swapRouter.swapTo(key, true, 100_000e18, TickMath.getSqrtPriceAtTick(-155));
        mark.set(997456450092453448, uint64(vm.getBlockTimestamp()));

        uint256 amount = 132371362122243270288;
        uint256 before0 = token0.balanceOf(bob);
        uint256 before1 = token1.balanceOf(bob);
        (uint160 spot,,,) = IPoolManager(address(pm)).getSlot0(key.toId());
        uint256 shares = _deposit(bob, amount, 0);
        vm.prank(bob);
        (uint256 burned,,) = engine.withdraw(shares, bob, 0, 0);
        assertEq(burned, shares);
        (uint160 afterSpot,,,) = IPoolManager(address(pm)).getSlot0(key.toId());
        assertEq(afterSpot, spot, "round trip must not move pool spot");
        uint256 out0 = token0.balanceOf(bob) + amount - before0;
        uint256 out1 = token1.balanceOf(bob) - before1;
        uint256 spotValue = out0 + MWV4PositionMath.quoteValue(out1, spot, true);
        emit log_named_uint("quote input", amount);
        emit log_named_uint("quote output at pool spot", spotValue);
        assertLe(spotValue, amount, "E3: round trip gained at pool spot");
    }
}
