// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Script, console2} from "forge-std/Script.sol";
import {MintwareTestStockFeed} from "./fixtures/MintwareTestStockFeed.sol";
contract PushTestStockPrice is Script {
    function run() external {
        require(block.chainid == 46630, "Robinhood testnet only");
        MintwareTestStockFeed feed = MintwareTestStockFeed(vm.envAddress("STOCK_FEED"));
        address owner = vm.envAddress("STOCK_MARKET_OWNER");
        require(feed.TEST_ONLY() && feed.owner() == owner, "test feed/owner mismatch");
        int256 answer = vm.envInt("STOCK_INITIAL_ANSWER");
        vm.startBroadcast(owner);
        feed.pushPrice(answer);
        vm.stopBroadcast();
        (,int256 actual,,,) = feed.latestRoundData();
        require(actual == answer, "price readback");
        console2.log("LAUNCH_OK");
    }
}
