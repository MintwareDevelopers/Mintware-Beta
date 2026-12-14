// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import { AgenticLivePriceSeed } from "../../test/fork/AgenticLivePriceSeed.sol";
import { console2 } from "forge-std/Script.sol";
import { MintwareMarketEngine } from "../../src/vaults/MintwareMarketEngine.sol";
import { MintwareMarketEngineCore } from "../../src/vaults/MintwareMarketEngineCore.sol";
import { MintwareMarketLifecycleModule } from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import { MintwareIdleYieldAdapter } from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import { ChainlinkUsdRatioMarketMark } from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { PoolIdLibrary, PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { SqrtPriceMath } from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { IERC20Metadata } from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import { Script } from "forge-std/Script.sol";

interface LivePriceFeed {
    function description() external view returns (string memory);
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

contract NewLivePriceMarket is Script {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;
    address constant OLD = 0xC8D6D490Da6Fa4451311464d154A32D876a3679B;
    address constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    address constant WETH = 0x4200000000000000000000000000000000000006;
    address constant ETH_FEED = 0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1;
    address constant USDC_FEED = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;
    IPoolManager constant PM = IPoolManager(0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408);
    // Conservative whole-sequence gas budgets, including creations, approvals and migration.
    // L2 execution estimate; rollup data fees and fee movement require extra funding.
    uint256 constant GAS_ESTIMATE = 22_000_000;

    function units(uint256 raw, uint256 decimals) private pure returns (string memory) {
        uint256 scale = 10 ** decimals;
        bytes memory fraction = bytes(vm.toString(scale + raw % scale));
        for (uint256 i; i < decimals; i++) fraction[i] = fraction[i + 1];
        assembly ("memory-safe") { mstore(fraction, decimals) }
        return string.concat(vm.toString(raw / scale), ".", string(fraction));
    }

    function seedAmounts(uint160 price, int24 center, int24 spacing, int24 half, uint256 budget, uint256 widthRaw)
        public pure returns (uint128 depth, uint256 need0, uint256 need1)
    {
        require(budget >= 1_000_000 && budget <= 100_000_000_000, "seed budget: 1..100000 USDC");
        require(widthRaw >= uint256(uint24(half * 2)) && widthRaw <= 12000, "seed width bounds");
        require(widthRaw % uint256(uint24(spacing)) == 0, "seed width must match spacing");
        int24 width = int24(int256(widthRaw));
        require(center - width >= TickMath.MIN_TICK && center + width <= TickMath.MAX_TICK, "seed tick bounds");
        uint160 seedUpper = TickMath.getSqrtPriceAtTick(center + width);
        // Invert the amount0 formula with downward rounding; token requirements round up.
        uint256 depthRaw = Math.mulDiv(budget, Math.mulDiv(price, seedUpper, 1 << 96), seedUpper - price);
        require(depthRaw > 0 && depthRaw <= uint256(uint128(type(int128).max)), "seed liquidity bounds");
        depth = uint128(depthRaw);
        need0 = SqrtPriceMath.getAmount0Delta(price, seedUpper, depth, true);
        need1 = SqrtPriceMath.getAmount1Delta(
            TickMath.getSqrtPriceAtTick(center - width), price, depth, true
        );
        require(need0 <= budget, "seed exceeds budget");
    }

    function verifyFeed(address feed, string memory description) private view {
        require(feed.code.length > 0, "feed code missing");
        require(
            keccak256(bytes(LivePriceFeed(feed).description())) == keccak256(bytes(description)),
            "feed identity"
        );
        require(LivePriceFeed(feed).decimals() == 8, "feed decimals");
        (uint80 round, int256 answer,, uint256 updated, uint80 answered) =
            LivePriceFeed(feed).latestRoundData();
        require(
            round > 0 && answered >= round && answer > 0 && updated > 0
                && updated <= block.timestamp && block.timestamp - updated <= 90000,
            "feed round"
        );
        console2.log(description, feed);
        console2.log("answer", uint256(answer));
        console2.log("updatedAt", updated);
    }

    function run() external returns (MintwareMarketEngine engine) {
        require(block.chainid == 84532 || block.chainid == 31337, "Base Sepolia only");
        address localKeeper = vm.envOr("NEW_MARKET_KEEPER", address(0));
        require(localKeeper == address(0) || (block.chainid == 31337 && !vm.envOr("NEW_MARKET_BROADCAST", false)),
            "keeper experiment: local simulation only");
        MintwareMarketEngine old = MintwareMarketEngine(OLD);
        address owner = old.owner();
        require(
            address(old.token0()) == USDC && address(old.token1()) == WETH
                && address(old.poolManager()) == address(PM),
            "old identity"
        );
        require(
            IERC20Metadata(USDC).decimals() == 6 && IERC20Metadata(WETH).decimals() == 18
                && USDC < WETH,
            "currency order/decimals"
        );
        verifyFeed(ETH_FEED, "ETH / USD");
        verifyFeed(USDC_FEED, "USDC / USD");
        // Preflight deployments are simulation-only, outside the broadcast envelope.
        ChainlinkUsdRatioMarketMark preview =
            new ChainlinkUsdRatioMarketMark(WETH, USDC, ETH_FEED, USDC_FEED, address(0), 0);
        (uint256 markWad,) = preview.latestMark();
        uint160 price = uint160(
            Math.mulDiv(Math.sqrt(Math.mulDiv(1e36, 1e12, markWad)), 1 << 96, 1e9)
        );
        int24 tick = TickMath.getTickAtSqrtPrice(price);
        PoolKey memory key =
            PoolKey(Currency.wrap(USDC), Currency.wrap(WETH), 3000, 60, IHooks(address(0)));
        // Documented Uniswap fee/spacing pairs, including the additional Base tiers.
        uint24[7] memory fees = [uint24(3000), 500, 10000, 100, 200, 300, 400];
        int24[7] memory spacings = [int24(60), 10, 200, 1, 4, 6, 8];
        bool available;
        for (uint256 i; i < fees.length; i++) {
            key.fee = fees[i];
            key.tickSpacing = spacings[i];
            (uint160 existing,,,) = PM.getSlot0(key.toId());
            if (existing == 0) {
                available = true;
                break;
            }
            console2.log("Already initialized fee", uint256(key.fee));
            console2.log("Already initialized spacing", int256(key.tickSpacing));
        }
        require(available, "all candidate tiers initialized; owner review required");
        int24 center = tick / key.tickSpacing * key.tickSpacing;
        if (tick < 0 && tick % key.tickSpacing != 0) center -= key.tickSpacing;
        // Half width 400..450 ticks, edges 200..250 ticks from center (< 5% guard).
        int24 half = (int24(400) + key.tickSpacing - 1) / key.tickSpacing * key.tickSpacing;
        int24 edge = int24(200) / key.tickSpacing * key.tickSpacing;
        int24 lower = center - half;
        int24 upper = center + half;
        uint256 budget = vm.envOr("NEW_MARKET_SEED_USDC", uint256(20_000_000));
        uint256 widthRaw = vm.envOr("NEW_MARKET_SEED_WIDTH_TICKS", uint256(1200));
        (uint128 depth, uint256 need0, uint256 need1) = seedAmounts(price, center, key.tickSpacing, half, budget, widthRaw);
        int24 width = int24(int256(widthRaw));
        console2.log("Seed liquidity", uint256(depth));
        console2.log("Seed half width ticks", widthRaw);
        console2.log("block", block.number);
        console2.log("owner", owner);
        console2.log("ExpectedPoolId");
        console2.logBytes32(PoolId.unwrap(key.toId()));
        console2.log("fee", uint256(key.fee));
        console2.log("spacing", int256(key.tickSpacing));
        console2.log("markWad", markWad);
        console2.log("sqrtPriceX96", uint256(price));
        console2.log("tick", int256(tick));
        console2.log("range lower", int256(lower));
        console2.log("range upper", int256(upper));
        console2.log("edge ticks", int256(edge));
        console2.log("max move ticks", int256(half));
        console2.log("cooldown seconds", uint256(3600));
        console2.log("max mark age: 90000 = slower heartbeat 86400 + 3600");
        console2.log("Seed USDC raw required", need0);
        console2.log("Seed WETH raw required", need1);
        uint256 bal0 = old.token0().balanceOf(owner);
        uint256 bal1 = old.token1().balanceOf(owner);
        if (bal0 < need0) console2.log("Missing USDC raw (Circle testnet faucet)", need0 - bal0);
        if (bal1 < need1) console2.log("Missing WETH raw (wrap testnet ETH)", need1 - bal1);
        // 22M gas: module 5M, mark 1M, init/seed 2M, engine 8M,
        // adapters/config/activate 3M, exit/deposit/approvals 3M. Conservative budget,
        // deliberately available even when token preflight refuses before simulation.
        uint256 gasCost = GAS_ESTIMATE * block.basefee;
        // Priority margin defaults to 1 gwei; NEW_MARKET_GAS_TIP_WEI may lower it on cheap testnets.
        uint256 gasTip = vm.envOr("NEW_MARKET_GAS_TIP_WEI", uint256(1 gwei));
        uint256 gasFunding = GAS_ESTIMATE * (block.basefee * 2 + gasTip);
        console2.log("Whole sequence gas estimate (conservative units)", GAS_ESTIMATE);
        console2.log("Current base fee wei", block.basefee);
        console2.log("Estimated execution ETH at current base fee", units(gasCost, 18));
        console2.log("Recommended execution ETH (2x base fee + priority margin)", units(gasFunding, 18));
        console2.log("Owner ETH balance", units(owner.balance, 18));
        uint256 wrap = bal1 < need1 ? need1 - bal1 : 0;
        console2.log(string.concat("Circle testnet faucet: ", units(bal0 < need0 ? need0 - bal0 : 0, 6), " USDC to ", vm.toString(owner)));
        console2.log(string.concat("Base Sepolia ETH faucet: ", units(owner.balance < gasFunding + wrap ? gasFunding + wrap - owner.balance : 0, 18), " ETH to ", vm.toString(owner)));
        console2.log(string.concat("Wrap ", units(wrap, 18), " ETH to WETH"));
        console2.log("Seed USDC", units(need0, 6));
        console2.log("Seed WETH", units(need1, 18));
        if (owner.balance < gasFunding) console2.log("Missing execution ETH", units(gasFunding - owner.balance, 18));
        require(owner.balance >= gasFunding, "insufficient ETH gas budget; no transactions prepared");
        require(
            bal0 >= need0 && bal1 >= need1, "insufficient seed balances; no transactions prepared"
        );
        uint256 shares = old.balanceOf(owner);
        require(shares > 0, "owner has no shares to migrate");
        uint256 supply = old.totalSupply();
        uint256 checkpoint = vm.snapshotState();
        vm.prank(owner);
        (uint256 burned, uint256 out0, uint256 out1) = old.withdraw(shares, owner, 0, 0);
        require(burned == shares, "partial exit; stop and review");
        require(vm.revertToState(checkpoint), "preflight restore");
        console2.log("Owner shares to migrate", shares);
        console2.log("Other shares staying", supply - shares);
        console2.log("Expected exit USDC raw", out0);
        console2.log("Expected exit WETH raw", out1);
        if (vm.envOr("NEW_MARKET_BROADCAST", false)) {
            uint256 privateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
            require(vm.addr(privateKey) == owner, "key must be owner");
            vm.startBroadcast(privateKey);
        } else {
            vm.startBroadcast(owner);
        }
        PM.initialize(key, price);
        AgenticLivePriceSeed seed = new AgenticLivePriceSeed(PM, owner);
        old.token0().approve(address(seed), need0);
        old.token1().approve(address(seed), need1);
        seed.modify(key, center - width, center + width, int128(depth));
        old.token0().approve(address(seed), 0);
        old.token1().approve(address(seed), 0);
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        require(
            address(module).codehash
                == 0x28815e2fe14cdfdbb34859daa3d34dcb34f1e09ab48c8ab6f9449c5c10e42172,
            "module pin"
        );
        ChainlinkUsdRatioMarketMark mark =
            new ChainlinkUsdRatioMarketMark(WETH, USDC, ETH_FEED, USDC_FEED, address(0), 0);
        // Testnet deployer owns policy; mainnet requires a Safe.
        MintwareMarketPolicy marketPolicy = new MintwareMarketPolicy(owner);
        engine = new MintwareMarketEngine(
            MintwareMarketEngineCore.MarketConfig({
                poolManager: address(PM),
                poolKey: key,
                quoteAsset: USDC,
                nonQuoteMark: address(mark),
                lifecycleModule: address(module), policy: address(marketPolicy),
                initialOwner: owner,
                tickLower: lower,
                tickUpper: upper,
                // Local keeper proof waits the REAL 48h timelock against frozen fork feeds.
                // A four-day age is local-only; no feed answer/timestamp is overwritten.
                maxMarkAge: localKeeper == address(0) ? uint64(90000) : uint64(4 days),
                maxSpotMarkDeviationBps: 500,
                minInitialContribution: 1000000,
                principalCap: 100000000000,
                maxPositionBps: 8000,
                recenterEdgeTicks: edge,
                maxRecenterTickMove: half,
                recenterCooldown: 3600
            })
        );
        MintwareIdleYieldAdapter a0 =
            new MintwareIdleYieldAdapter(USDC, address(engine), owner, type(uint256).max);
        MintwareIdleYieldAdapter a1 =
            new MintwareIdleYieldAdapter(WETH, address(engine), owner, type(uint256).max);
        engine.configureAdapters(address(a0), address(a1));
        engine.setGuardian(old.guardian());
        engine.activate();
        if (localKeeper != address(0)) {
            MintwareMarketLifecycleModule keeperApi = MintwareMarketLifecycleModule(address(engine));
            keeperApi.keeperConfigure(0, uint160(localKeeper), 0);
            marketPolicy.configure(address(engine), 2, 1_000_000e6, 0);
            marketPolicy.configure(address(engine), 3, 10_000_000e6, 0);
            marketPolicy.configure(address(engine), 4, 60, 0);
            marketPolicy.configure(address(engine), 5, 200, 0);
            marketPolicy.configure(address(engine), 6, 2000, 0);
        }
        bal0 = old.token0().balanceOf(owner);
        bal1 = old.token1().balanceOf(owner);
        (burned,,) = old.withdraw(shares, owner, out0 * 99 / 100, out1 * 99 / 100);
        require(
            burned == shares && old.balanceOf(owner) == 0 && old.totalSupply() == supply - shares,
            "partial exit; do not retry blindly"
        );
        out0 = old.token0().balanceOf(owner) - bal0;
        out1 = old.token1().balanceOf(owner) - bal1;
        old.token0().approve(address(engine), out0);
        old.token1().approve(address(engine), out1);
        uint256 minShares = (out0 + Math.mulDiv(out1, markWad, 1e30)) * 1e12 * 99 / 100;
        engine.deposit(out0, out1, minShares);
        vm.stopBroadcast();
        console2.log("NewEngine", address(engine));
        console2.log("MarketPolicy", address(marketPolicy));
        console2.log("LiveMark", address(mark));
        console2.log("LifecycleModule", address(module));
        console2.log("SeedCustodian", address(seed));
        console2.log("adapter0", address(a0));
        console2.log("adapter1", address(a1));
        console2.log("Migrated USDC raw", out0);
        console2.log("Migrated WETH raw", out1);
        console2.log("minShares", minShares);
        console2.log("New engine runtime hash");
        console2.logBytes32(address(engine).codehash);
        console2.log(
            "Follow-ups ONLY: config/deployments.json; register-market-engine.mjs --apply --replace; supersede old entry, retain exits."
        );
    }
}
