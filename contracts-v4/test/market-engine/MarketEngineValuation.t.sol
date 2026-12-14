// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MWMarketValuation} from "../../src/lib/MWMarketValuation.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract MarketEngineValuationTest is Test {
    MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
    function testFuzz_extraction_preserves_guard(uint8 ad, uint8 qd, uint96 price,
        int24 tick, bool quote0, uint16 bps) public view {
        ad = uint8(bound(ad, 0, 18)); qd = uint8(bound(qd, 0, 18));
        tick = int24(bound(int256(tick), -100000, 100000));
        bps = uint16(bound(bps, 1, 10000));
        uint160 spot = TickMath.getSqrtPriceAtTick(tick);
        uint256 unit = 10 ** ad;
        uint256 marked = MWMarketValuation.quoteValueRaw(unit, ad, qd, price);
        uint256 pooled = MWV4PositionMath.quoteValue(unit, spot, quote0);
        uint256 delta = pooled > marked ? pooled - marked : marked - pooled;
        bool expected = marked != 0 && pooled != 0 && delta <= Math.mulDiv(marked, bps, 10000);
        (bool ok, bytes memory result) = address(module).staticcall(abi.encodeCall(
            module.assertPoolSpotNearMark, (price, spot, quote0, ad, qd, bps)));
        assertEq(ok, expected);
        if (!ok) assertEq(result, abi.encodeWithSelector(MintwareMarketLifecycleModule.PoolMarkDeviationExceeded.selector));
    }
}
