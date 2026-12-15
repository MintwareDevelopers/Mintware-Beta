// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { Script, console2 } from "forge-std/Script.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { PoolIdLibrary, PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { SwapParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { PoolSwapTest } from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";

interface IWETH { function deposit() external payable; function approve(address, uint256) external returns (bool); function balanceOf(address) external view returns (uint256); }
interface IEngine { function readPricesForExit() external view returns (uint256, uint256); }

/// Base Sepolia only: one capped WETH->USDC swap that returns the thin seed pool to the engine's
/// live Chainlink mark (docs/agentic/base-band-remedy.md). The sqrt-price limit stops at the mark.
contract BaseBandRebalance is Script {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    IPoolManager constant PM = IPoolManager(0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408);
    PoolSwapTest constant ROUTER = PoolSwapTest(0x8B5bcC363ddE2614281aD875bad385E0A785D3B9);
    address constant ENGINE = 0x582eB19E98E6EfA732C1D8065984dF5a8baF2ff6;
    address constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    address constant WETH = 0x4200000000000000000000000000000000000006;
    address constant OWNER = 0x9c646C48a302f4725450669f1218d3FDb3e933AD;
    uint256 constant MAX_IN = 2_700_000_000_000_000; // 0.0027 WETH ceiling; the price limit decides actual use
    uint256 constant WRAP = 2_520_000_000_000_000;

    function spotQuote(uint160 s) internal pure returns (uint256) {
        uint256 q = 1 << 96; // quote (USDC) is token0: two-stage floor matching the engine/monitor
        return Math.mulDiv(Math.mulDiv(1e18, q, s), q, s);
    }

    function run() external {
        require(block.chainid == 84532, "base sepolia only");
        PoolKey memory key = PoolKey(Currency.wrap(USDC), Currency.wrap(WETH), 200, 4, IHooks(address(0)));
        require(PoolId.unwrap(key.toId()) == 0x19f6446b131e273224f1ab9ade160960c47e174a3ef7ad1e00276717a377d45f, "pool id");
        require(address(ROUTER.manager()) == address(PM), "router manager");
        vm.prank(ENGINE); // read-only: the engine only answers its own price query (as the monitor reads it)
        (, uint256 price1) = IEngine(ENGINE).readPricesForExit();
        uint256 markQuote = price1 * 1e6 / 1e18;
        (uint160 sqrtNow,,,) = PM.getSlot0(key.toId());
        uint160 target = uint160(Math.sqrt(Math.mulDiv(1e18, 1 << 192, markQuote)));
        console2.log("mark USDC raw", markQuote);
        console2.log("spot before", spotQuote(sqrtNow));
        require(target > sqrtNow, "spot already at or below mark");

        bool live = vm.envOr("BAND_BROADCAST", false);
        if (live) vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY")); else vm.startBroadcast(OWNER);
        uint256 have = IWETH(WETH).balanceOf(OWNER);
        if (have < MAX_IN) IWETH(WETH).deposit{ value: WRAP }();
        IWETH(WETH).approve(address(ROUTER), MAX_IN);
        ROUTER.swap(key, SwapParams({ zeroForOne: false, amountSpecified: -int256(MAX_IN), sqrtPriceLimitX96: target }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }), "");
        IWETH(WETH).approve(address(ROUTER), 0);
        vm.stopBroadcast();

        (uint160 sqrtAfter,,,) = PM.getSlot0(key.toId());
        uint256 spotAfter = spotQuote(sqrtAfter);
        uint256 dev = spotAfter > markQuote ? spotAfter - markQuote : markQuote - spotAfter;
        console2.log("spot after", spotAfter);
        console2.log("deviation bps", dev * 10000 / markQuote);
        require(dev * 10000 <= markQuote * 100, "not within 1% of mark");
    }
}
