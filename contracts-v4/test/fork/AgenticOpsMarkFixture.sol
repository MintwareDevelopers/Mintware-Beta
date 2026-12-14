// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @dev TEST ONLY: a dated observation for the fork's otherwise immutable fixed test mark.
/// The harness explicitly logs copying this runtime to the mark address on local Anvil.
/// Engine bytecode, admission, range and risk bounds remain unchanged.
contract AgenticOpsMarkFixture {
    address public immutable asset;
    address public immutable quoteAsset;
    uint256 public immutable priceWad;
    uint64 public immutable updatedAt;
    constructor(address asset_, address quote_, uint256 priceWad_) {
        asset = asset_; quoteAsset = quote_; priceWad = priceWad_; updatedAt = uint64(block.timestamp);
    }
    function latestMark() external view returns (uint256, uint64) { return (priceWad, updatedAt); }
}

import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
/// @dev Test-only counterparty depth so the prepared deployment can actually swap.
contract AgenticOpsLiquidityFixture is PoolModifyLiquidityTest {
    constructor(IPoolManager manager) PoolModifyLiquidityTest(manager) {}
}
