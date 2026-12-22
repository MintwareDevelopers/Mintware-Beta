// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";

import {MintwareMarketEngine} from "../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketPolicy} from "../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketEngineCore} from "../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareERC4626YieldAdapter} from "../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MintwareIdleYieldAdapter} from "../src/vaults/MintwareIdleYieldAdapter.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {FreshTestMark} from "./DeployMarketTestMark.s.sol";
import {AgenticLivePriceSeed} from "../test/fork/AgenticLivePriceSeed.sol";

interface ITestFaucet { function mint(address token, address to, uint256 amount) external returns (uint256); }
interface IFaucetOwned { function owner() external view returns (address); }
interface IPriceFeed {
    function description() external view returns (string memory);
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @notice One-shot launch of the Base Sepolia WBTC/USDC test market whose idle dollars are lent on Aave v3.
///         Uses Aave's own freely mintable test tokens, so it opens with real depth and costs only gas.
/// @dev    - LAUNCH_AAVE_ERC4626_VAULT is required: a verified static-aToken wrapper whose asset() is test USDC.
///         - Dollars: MintwareERC4626YieldAdapter over that wrapper. Bitcoin: idle custody, because Aave's test WBTC reserve is at its cap.
///         - The mark is fixed at the BTC/USD feed's price at launch. A live mark closes deposits once nobody
///           trades the test pool back into line (seen on the WETH market: 2.5% off after two days, limit 5%).
///         - Reuses the live lifecycle module (codehash-pinned by the engine) ; fees start at zero in a fresh policy.
///         Run through scripts/ops/launch-lending-market.mjs. Never for a market that holds real value.
contract LaunchLendingMarket is Script {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    address internal OWNER; // LAUNCH_OWNER: the Privy wallet that signs every step and owns the market
    IPoolManager public constant PM = IPoolManager(0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408);
    address public constant WBTC = 0x54114591963CF60EF3aA63bEfD6eC263D98145a4;
    address public constant USDC = 0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f; // Aave's test USDC, not Circle's
    address public constant BTC_FEED = 0x0FB99723Aee6f420beAD13e6bBB79b7E6F034298;
    address internal MODULE; // explicit MARKET_LIFECYCLE_MODULE, never an historical default

    uint256 constant SEED_BTC = 0.86e8; // with START_BTC this is 1 WBTC, the most the faucet gives at once. Other traders' depth, spread wide so the price is hard to push around
    uint256 constant START_BTC = 0.14e8; // the owner's own first share
    uint256 constant START_USDC = 10_000e6;
    int24 constant HALF_WIDTH = 1200;
    int24 constant SEED_WIDTH = 6000;

    struct Launch {
        MintwareMarketEngine engine;
        MintwareERC4626YieldAdapter lender;
        MintwareIdleYieldAdapter rest;
        FreshTestMark mark;
        MintwareMarketPolicy policy;
        AgenticLivePriceSeed seed;
        PoolKey key;
    }

    function run() external returns (Launch memory l) {
        MODULE = vm.envAddress("MARKET_LIFECYCLE_MODULE");
        require(MODULE.codehash == 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1, "lifecycle module hash");
        require(block.chainid == 84532 || block.chainid == 31337, "Base Sepolia only");
        OWNER = vm.envAddress("LAUNCH_OWNER");
        require(OWNER != address(0) && OWNER.code.length == 0, "owner");
        address yieldVault = vm.envAddress("LAUNCH_AAVE_ERC4626_VAULT");
        require(yieldVault.code.length > 0, "LAUNCH_AAVE_ERC4626_VAULT: missing wrapper code");
        require(IERC4626(yieldVault).asset() == USDC, "LAUNCH_AAVE_ERC4626_VAULT: wrong asset");
        uint256 price = _btcPrice();
        uint160 sqrtPrice = uint160(Math.mulDiv(Math.sqrt(price / 100 * 1e18), 1 << 96, 1e18)); // 6 vs 8 decimals
        l.key = _freshPool();
        int24 spacing = l.key.tickSpacing;
        int24 center = TickMath.getTickAtSqrtPrice(sqrtPrice) / spacing * spacing;
        uint128 depth = uint128(
            Math.mulDiv(
                SEED_BTC,
                Math.mulDiv(sqrtPrice, TickMath.getSqrtPriceAtTick(center + SEED_WIDTH), 1 << 96),
                TickMath.getSqrtPriceAtTick(center + SEED_WIDTH) - sqrtPrice
            )
        );
        uint256 seedUsdc =
            SqrtPriceMath.getAmount1Delta(TickMath.getSqrtPriceAtTick(center - SEED_WIDTH), sqrtPrice, depth, true);
        ITestFaucet faucet = ITestFaucet(IFaucetOwned(USDC).owner());
        require(IFaucetOwned(WBTC).owner() == address(faucet), "token faucet changed");

        vm.startBroadcast(OWNER);
        faucet.mint(WBTC, OWNER, SEED_BTC + START_BTC);
        faucet.mint(USDC, OWNER, seedUsdc + START_USDC);

        PM.initialize(l.key, sqrtPrice);
        l.seed = new AgenticLivePriceSeed(PM, OWNER);
        IERC20(WBTC).approve(address(l.seed), SEED_BTC + 1);
        IERC20(USDC).approve(address(l.seed), seedUsdc);
        l.seed.modify(l.key, center - SEED_WIDTH, center + SEED_WIDTH, int128(depth));
        IERC20(WBTC).approve(address(l.seed), 0);
        IERC20(USDC).approve(address(l.seed), 0);

        l.mark = new FreshTestMark(WBTC, USDC, price);
        l.policy = new MintwareMarketPolicy(OWNER);
        l.engine = new MintwareMarketEngine(_config(l.key, address(l.mark), address(l.policy), center));
        l.rest = new MintwareIdleYieldAdapter(WBTC, address(l.engine), OWNER, type(uint256).max);
        l.lender = new MintwareERC4626YieldAdapter(USDC, yieldVault, address(l.engine), OWNER);
        l.engine.configureAdapters(address(l.rest), address(l.lender));
        l.engine.setGuardian(OWNER);
        l.engine.activate();

        uint256 startBtc = START_BTC - 1; // the pool rounds the seed up by at most one unit
        IERC20(WBTC).approve(address(l.engine), startBtc);
        IERC20(USDC).approve(address(l.engine), START_USDC);
        l.engine.deposit(startBtc, START_USDC, 1);
        // Put the Bitcoin and about the same value of dollars to work in the pool; leave the rest lent.
        l.engine.deployLiquidity(startBtc, Math.mulDiv(startBtc, price, 1e20), false, 0, 0, 0, 1);
        uint256 cash0 = IERC20(WBTC).balanceOf(address(l.engine));
        uint256 cash1 = IERC20(USDC).balanceOf(address(l.engine));
        // Keep a few units back so a last-digit rounding difference can't fail the final step.
        if (cash0 > 10 || cash1 > 10) l.engine.allocateIdle(cash0 > 10 ? cash0 - 10 : 0, cash1 > 10 ? cash1 - 10 : 0);
        vm.stopBroadcast();

        _check(l);
        console2.log("LAUNCH_OK");
        console2.log("engine", address(l.engine));
        console2.log("lender_adapter", address(l.lender));
        console2.log("idle_adapter", address(l.rest));
        console2.log("mark", address(l.mark));
        console2.log("policy", address(l.policy));
        console2.log("seed", address(l.seed));
        console2.log("pool_id", vm.toString(PoolId.unwrap(l.key.toId())));
        console2.log("codehash", vm.toString(address(l.engine).codehash));
        console2.log("fee", uint256(l.key.fee));
        console2.log("btc_price_usd", price / 1e18);
        console2.log("nav_usdc", l.engine.totalNav() / 1e6);
        console2.log("lent_usdc", l.lender.totalAssets() / 1e6);
    }

    function _btcPrice() internal view returns (uint256) {
        require(
            keccak256(bytes(IPriceFeed(BTC_FEED).description())) == keccak256("BTC / USD")
                && IPriceFeed(BTC_FEED).decimals() == 8,
            "feed identity"
        );
        (, int256 answer,, uint256 updated,) = IPriceFeed(BTC_FEED).latestRoundData();
        require(answer > 0 && block.timestamp - updated <= 1 days, "feed is stale");
        return uint256(answer) / 1e8 * 1e18; // whole dollars are precise enough for a fixed test price
    }

    /// Anyone can create a pool at any price, so never assume the usual one is ours.
    function _freshPool() internal view returns (PoolKey memory key) {
        require(IERC20Metadata(WBTC).decimals() == 8 && IERC20Metadata(USDC).decimals() == 6 && WBTC < USDC, "tokens");
        uint24[4] memory fees = [uint24(3000), 2500, 2000, 4000];
        for (uint256 i; i < fees.length; i++) {
            key = PoolKey(Currency.wrap(WBTC), Currency.wrap(USDC), fees[i], 60, IHooks(address(0)));
            (uint160 existing,,,) = PM.getSlot0(key.toId());
            if (existing == 0) return key;
        }
        revert("every candidate pool already exists");
    }

    function _config(PoolKey memory key, address mark, address policy, int24 center)
        internal
        view
        returns (MintwareMarketEngineCore.MarketConfig memory c)
    {
        c.poolManager = address(PM);
        c.poolKey = key;
        c.quoteAsset = USDC;
        c.nonQuoteMark = mark;
        c.lifecycleModule = MODULE;
        c.policy = policy;
        c.initialOwner = OWNER;
        c.tickLower = center - HALF_WIDTH;
        c.tickUpper = center + HALF_WIDTH;
        c.maxMarkAge = 365 days;
        c.maxSpotMarkDeviationBps = 500;
        c.minInitialContribution = 1e6;
        c.principalCap = 1_000_000e6;
        c.maxPositionBps = 8000;
        c.recenterEdgeTicks = 600;
        c.maxRecenterTickMove = 1200;
        c.recenterCooldown = 1 hours;
    }

    function _check(Launch memory l) internal view {
        require(l.engine.activated() && l.engine.owner() == OWNER, "not open");
        require(address(l.engine.adapter1()) == address(l.lender), "dollars not wired to the lender");
        require(l.lender.vault() == address(l.engine), "lender pays someone else");
        require(l.engine.positionLiquidity() > 0, "nothing in the pool");
        uint256 lent = l.lender.totalAssets();
        uint256 nav = l.engine.totalNav();
        require(lent * 10 >= nav, "less than a tenth is lent");
        uint256 put = START_USDC + Math.mulDiv(START_BTC, FreshTestMark(address(l.mark)).priceWad(), 1e20);
        require(nav * 1000 >= put * 999 && nav * 1000 <= put * 1001, "value went missing");
        require(l.engine.balanceOf(OWNER) == l.engine.totalSupply(), "someone else holds shares");
    }
}
