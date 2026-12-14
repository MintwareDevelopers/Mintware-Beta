// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {OwnedIssuerToken, IssuerAllowlist} from "../rwa/OwnedPoolFixtures.sol";
import {MintwareRwaAppraisalHook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {MintwareOwnedPoolMarketEngine} from "../../src/vaults/MintwareOwnedPoolMarketEngine.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {PermissionsAdapterFactory} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/PermissionsAdapterFactory.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
/// @dev Local-only fixture, deliberately cannot be mistaken for MIFT1. No royalty implementation.
contract AgenticMartelinvestStandIn is OwnedIssuerToken {
    constructor() OwnedIssuerToken(18, true) { require(block.chainid == 31337, "local fork only"); }
    function name() public pure override returns (string memory) { return unicode"STAND-IN — not MIFT1"; }
    function symbol() public pure override returns (string memory) { return unicode"STAND-IN — not MIFT1"; }
}
/// @dev CREATE2 and tick arithmetic only; never grants permission to a public chain.
contract AgenticMartelinvestHelper {
    constructor() { require(block.chainid == 31337, "local fork only"); }
    function create(bytes memory code, bytes32 salt) external returns (address deployed) {
        assembly ("memory-safe") { deployed := create2(0, add(code, 32), mload(code), salt) }
        require(deployed != address(0), "create2 failed");
    }
    function price(uint160 sqrtPrice) external pure returns (int24 tick, uint160 rounded) {
        tick = TickMath.getTickAtSqrtPrice(sqrtPrice) / 60 * 60;
        rounded = TickMath.getSqrtPriceAtTick(tick);
    }
}
