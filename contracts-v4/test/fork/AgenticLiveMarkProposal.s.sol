// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";

import {Script, console2} from "forge-std/Script.sol";
import {MintwareMarketEngine} from "../../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {ChainlinkUsdRatioMarketMark} from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";

interface ProposalFeed {
    function description() external view returns (string memory);
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80,int256,uint256,uint256,uint80);
}

/// @dev New installer for review. No activation or migration is attempted automatically.
contract AgenticLiveMarkProposal is Script {
    address constant OLD = 0xC8D6D490Da6Fa4451311464d154A32D876a3679B;
    address constant ETH_FEED = 0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1;
    address constant USDC_FEED = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;

    function verifyFeed(address feed, string memory description) public view {
        require(feed.code.length > 0, "feed code missing");
        require(keccak256(bytes(ProposalFeed(feed).description())) == keccak256(bytes(description)), "feed identity");
        require(ProposalFeed(feed).decimals() == 8, "feed decimals");
        (uint80 round, int256 answer,, uint256 updated, uint80 answered) = ProposalFeed(feed).latestRoundData();
        require(round > 0 && answered >= round && answer > 0 && updated > 0 && updated <= block.timestamp && block.timestamp - updated <= 90000, "feed round");
        console2.log(description, feed);
        console2.log("answer", uint256(answer)); console2.log("updatedAt", updated);
    }

    function run() external returns (MintwareMarketEngine engine) {
        require(block.chainid == 84532 || block.chainid == 31337, "Base Sepolia or local fork only");
        verifyFeed(ETH_FEED, "ETH / USD"); verifyFeed(USDC_FEED, "USDC / USD");
        MintwareMarketEngine old = MintwareMarketEngine(OLD);
        (Currency c0, Currency c1, uint24 fee, int24 spacing, IHooks hooks) = old.poolKey();
        // Immutable risk values mirror redeploy-engines.sh; verify the public mutable fields live.
        MintwareMarketEngineCore.MarketConfig memory config = MintwareMarketEngineCore.MarketConfig({
            poolManager: address(old.poolManager()), poolKey: PoolKey(c0,c1,fee,spacing,hooks),
            quoteAsset: address(old.quoteAsset()), nonQuoteMark: address(0), lifecycleModule: address(old.lifecycleModule()), policy: address(0),
            initialOwner: old.owner(), tickLower: old.tickLower(), tickUpper: old.tickUpper(),
            maxMarkAge: 90000, maxSpotMarkDeviationBps: 500, minInitialContribution: 1000000,
            principalCap: 100000000000, maxPositionBps: 8000,
            recenterEdgeTicks: old.recenterEdgeTicks(), maxRecenterTickMove: old.maxRecenterTickMove(), recenterCooldown: old.recenterCooldown()
        });
        console2.log("retained lifecycle module", config.lifecycleModule);
        console2.log("retained tickLower", int256(config.tickLower));
        console2.log("retained tickUpper", int256(config.tickUpper));
        if (config.lifecycleModule.codehash != 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1) {
            console2.log("BLOCKED: retained lifecycle module hash differs from current constructor pin");
            console2.logBytes32(config.lifecycleModule.codehash);
            console2.log("Owner must review deploying the current MintwareMarketLifecycleModule before migration.");
            require(!vm.envOr("LIVE_MARK_BROADCAST", false), "incompatible module: broadcast refused");
            return MintwareMarketEngine(address(0));
        }
        // Address-based broadcast supports simulation without a private key. The shell wrapper
        // permits actual broadcast only with an explicitly exported matching owner key.
        if (vm.envOr("LIVE_MARK_BROADCAST", false)) {
            uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
            require(vm.addr(key) == old.owner(), "key must belong to owner");
            vm.startBroadcast(key);
        } else vm.startBroadcast(old.owner());
        ChainlinkUsdRatioMarketMark mark = new ChainlinkUsdRatioMarketMark(address(old.token1()), address(old.token0()), ETH_FEED, USDC_FEED, address(0), 0);
        config.nonQuoteMark = address(mark);
        config.policy = address(new MintwareMarketPolicy(old.owner()));
        engine = new MintwareMarketEngine(config);
        MintwareIdleYieldAdapter a0 = new MintwareIdleYieldAdapter(address(old.token0()),address(engine),old.owner(),type(uint256).max);
        MintwareIdleYieldAdapter a1 = new MintwareIdleYieldAdapter(address(old.token1()),address(engine),old.owner(),type(uint256).max);
        engine.configureAdapters(address(a0),address(a1)); engine.setGuardian(old.guardian());
        vm.stopBroadcast();
        console2.log("LiveMark", address(mark)); console2.log("NewEngine", address(engine));
        console2.log("adapter0", address(a0)); console2.log("adapter1", address(a1));
        console2.log("tickLower", int256(config.tickLower)); console2.log("tickUpper", int256(config.tickUpper));
        console2.log("maxMarkAge", uint256(config.maxMarkAge));
        // This eth_call proves readiness but never activates the deployed engine.
        vm.prank(old.owner());
        try engine.activate() { console2.log("Activation simulation: PASS"); }
        catch (bytes memory reason) { console2.log("Activation simulation: BLOCKED"); console2.logBytes(reason); }
    }
}
