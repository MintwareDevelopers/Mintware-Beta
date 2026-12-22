// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {MintwareMarketSessions as Sessions} from "../src/vaults/MintwareMarketSessions.sol";
import {RobinhoodStockMarketMark as StockMark} from "../src/vaults/RobinhoodStockMarketMark.sol";
import {MintwareTestStockFeed} from "./fixtures/MintwareTestStockFeed.sol";
import {StockTestnetCalendar} from "./lib/StockTestnetCalendar.sol";
import {MintwareLiquidHook} from "../src/rwa/MintwareLiquidHook.sol";
import {MintwareMarketEngine} from "../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketEngineCore} from "../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketPolicy} from "../src/vaults/MintwareMarketPolicy.sol";
import {MintwareIdleYieldAdapter} from "../src/vaults/MintwareIdleYieldAdapter.sol";
import {IMarketAssetMark} from "../src/vaults/IMarketAssetMark.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {HookMiner} from "@uniswap/v4-hooks-public/src/utils/HookMiner.sol";

/// @notice T19, simulation only via privy-forge-run; explicit address broadcasters, no key input.
contract InstallStockTestnet is Script {
    address public constant MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address public constant MODULE = 0xc203D43999D84A317690C0507Fd4178cEE6e7424;
    address public constant FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    bytes32 public constant MODULE_HASH = 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1;
    struct Inputs {
        address protocolOwner;
        address marketOwner;
        address guardian;
        address stock;
        address quote;
        address feed; // nonzero selects a real AggregatorV3 without any contract change
        int256 initialAnswer; // eight decimals, test feed only
        uint256 stockSeed;
        uint256 quoteSeed;
    }
    struct Installed {
        Sessions calendar;
        address feed;
        StockMark mark;
        MintwareLiquidHook hook;
        MintwareMarketEngine engine;
        PoolKey key;
    }

    function run() external returns (Installed memory r) {
        Inputs memory p = Inputs(vm.envAddress("STOCK_PROTOCOL_OWNER"), vm.envAddress("STOCK_MARKET_OWNER"),
            vm.envAddress("STOCK_GUARDIAN"), vm.envAddress("STOCK_ASSET"), vm.envAddress("STOCK_QUOTE"),
            vm.envAddress("STOCK_FEED"), vm.envInt("STOCK_INITIAL_ANSWER"),
            vm.envUint("STOCK_SEED"), vm.envUint("STOCK_QUOTE_SEED"));
        r = install(p);
        console2.log("calendar", address(r.calendar));
        console2.log("feed", r.feed);
        console2.log("mark", address(r.mark));
        console2.log("hook", address(r.hook));
        console2.log("engine", address(r.engine));
        console2.log("policy", address(r.engine.policy()));
        console2.log("adapter0", address(r.engine.adapter0()));
        console2.log("adapter1", address(r.engine.adapter1()));
        console2.log("codehash", vm.toString(address(r.engine).codehash));
        console2.log("hook_codehash", vm.toString(address(r.hook).codehash));
        console2.log("calendar_codehash", vm.toString(address(r.calendar).codehash));
        console2.log("mark_codehash", vm.toString(address(r.mark).codehash));
        console2.log("feed_codehash", vm.toString(r.feed.codehash));
        console2.log("policy_codehash", vm.toString(address(r.engine.policy()).codehash));
        console2.log("adapter0_codehash", vm.toString(address(r.engine.adapter0()).codehash));
        console2.log("adapter1_codehash", vm.toString(address(r.engine.adapter1()).codehash));
        console2.log("LAUNCH_OK");
    }

    function install(Inputs memory p) public returns (Installed memory r) {
        require(block.chainid == 46630, "Robinhood testnet only");
        require(block.timestamp < StockTestnetCalendar.VALID_UNTIL, "calendar expired: publish next year");
        require(MODULE.codehash == MODULE_HASH, "lifecycle module hash");
        require(MANAGER.code.length != 0 && FACTORY.code.length != 0, "missing v4/CREATE2 factory");
        require(p.protocolOwner != address(0) && p.marketOwner != address(0) && p.guardian != address(0)
            && p.protocolOwner != p.marketOwner && p.protocolOwner != p.guardian && p.marketOwner != p.guardian, "separate seats");
        uint8 ds = IERC20Metadata(p.stock).decimals();
        uint8 dq = IERC20Metadata(p.quote).decimals();
        require(ds == 18 && dq <= 18 && p.stock != p.quote, "stock/quote decimals");
        require(p.stockSeed > 0 && p.stockSeed <= 5e18 && p.quoteSeed > 0, "seed: at most one faucet claim");
        require(IERC20Metadata(p.stock).balanceOf(p.marketOwner) >= p.stockSeed, "RWA_ORACLE stock shortfall");
        require(IERC20Metadata(p.quote).balanceOf(p.protocolOwner) >= p.quoteSeed, "GATEWAY_ORACLE quote shortfall");
        Sessions.Closure[] memory holidays = StockTestnetCalendar.closures();
        for (uint256 i; i < holidays.length; ++i) {
            if (holidays[i].end <= block.timestamp) continue;
            require(holidays[i].start >= block.timestamp + 48 hours, "holiday requires 48h notice: retry after closure");
        }
        uint256 count;
        for (uint256 i; i < holidays.length; ++i) if (holidays[i].end > block.timestamp) ++count;
        Sessions.Closure[] memory active = new Sessions.Closure[](count);
        uint256 cursor;
        for (uint256 i; i < holidays.length; ++i) if (holidays[i].end > block.timestamp) active[cursor++] = holidays[i];
        console2.log("closures_count", count);
        console2.log("calendar_config_hash", vm.toString(keccak256(abi.encode(
            StockTestnetCalendar.windows(), StockTestnetCalendar.transitions(), active))));
        vm.startBroadcast(p.marketOwner);
        r.calendar = new Sessions(p.marketOwner, StockTestnetCalendar.windows(), StockTestnetCalendar.transitions());
        for (uint256 i; i < holidays.length; ++i) {
            if (holidays[i].end <= block.timestamp) continue;
            r.calendar.addClosure(holidays[i].start, holidays[i].end);
        }
        r.feed = p.feed == address(0) ? address(new MintwareTestStockFeed(p.marketOwner, p.initialAnswer)) : p.feed;
        StockMark.Config memory mc;
        mc.stockFeed = r.feed;
        mc.fixedQuote = true; // TEST quote tUSDG explicitly valued at $1
        mc.maxAge = 1 hours;
        mc.closedMaxAge = 3 days;
        mc.corporateActionWindow = 1 days;
        mc.corporateActionPostWindow = 1 days;
        mc.corporateActionSettleDelay = 1 hours;
        mc.requiredProbes = 30; // paused + all three multiplier selectors on Robinhood testnet
        mc.minStockUsdWad = 0.01e18;
        mc.maxStockUsdWad = 1_000_000e18;
        mc.minQuoteUsdWad = 1e18;
        mc.maxQuoteUsdWad = 1e18;
        console2.log("mark_config_hash", vm.toString(keccak256(abi.encode(mc))));
        r.mark = StockMark(_create("RobinhoodStockMarketMark.sol:RobinhoodStockMarketMark",
            abi.encode(p.marketOwner, p.stock, p.quote, r.calendar, mc)));
        r.hook = _hook(p, r.mark);
        _hookMarkAgeCoversClosures(r.hook);
        r.key = p.stock < p.quote
            ? PoolKey(Currency.wrap(p.stock), Currency.wrap(p.quote), 0x800000, 60, IHooks(address(r.hook)))
            : PoolKey(Currency.wrap(p.quote), Currency.wrap(p.stock), 0x800000, 60, IHooks(address(r.hook)));
        (uint256 price,) = r.mark.latestMark();
        uint160 sqrtPrice = initialSqrtPrice(price, ds, dq, p.quote < p.stock);
        IPoolManager(MANAGER).initialize(r.key, sqrtPrice);
        require(IERC20Metadata(p.stock).transfer(p.protocolOwner, p.stockSeed), "stock seed transfer");
        vm.stopBroadcast();

        vm.startBroadcast(p.protocolOwner);
        MintwareMarketPolicy policy = new MintwareMarketPolicy(p.protocolOwner);
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = MANAGER;
        c.poolKey = r.key;
        c.quoteAsset = p.quote;
        c.nonQuoteMark = address(r.mark);
        c.lifecycleModule = MODULE;
        c.policy = address(policy);
        c.initialOwner = p.protocolOwner;
        c.tickLower = -887220;
        c.tickUpper = 887220;
        c.maxMarkAge = 3 days;
        c.maxSpotMarkDeviationBps = 500;
        c.minInitialContribution = 10 ** dq;
        c.principalCap = 10_000_000 * 10 ** dq;
        c.maxPositionBps = 8000;
        c.recenterEdgeTicks = 120;
        c.maxRecenterTickMove = 600;
        c.recenterCooldown = 1 hours;
        r.engine = MintwareMarketEngine(_create("MintwareMarketEngine.sol:MintwareMarketEngine", abi.encode(c)));
        MintwareIdleYieldAdapter a0 = new MintwareIdleYieldAdapter(Currency.unwrap(r.key.currency0), address(r.engine), p.protocolOwner, type(uint256).max);
        MintwareIdleYieldAdapter a1 = new MintwareIdleYieldAdapter(Currency.unwrap(r.key.currency1), address(r.engine), p.protocolOwner, type(uint256).max);
        r.engine.configureAdapters(address(a0), address(a1));
        r.engine.setGuardian(p.guardian);
        r.engine.activate();
        require(IERC20Metadata(p.stock).approve(address(r.engine), p.stockSeed), "stock approval");
        require(IERC20Metadata(p.quote).approve(address(r.engine), p.quoteSeed), "quote approval");
        (uint256 amount0, uint256 amount1) = p.stock < p.quote ? (p.stockSeed, p.quoteSeed) : (p.quoteSeed, p.stockSeed);
        r.engine.deposit(amount0, amount1, 1);
        r.engine.deployLiquidity(amount0 / 2, amount1 / 2, false, 0, 0, 0, 1);
        policy.configure(address(r.engine), 1, uint160(p.protocolOwner), 0);
        policy.configure(address(r.engine), 7, uint160(p.protocolOwner), 0);
        vm.stopBroadcast();
        require(r.engine.activated() && r.engine.totalSupply() > 0 && r.engine.positionLiquidity() > 0, "seed verification");
        require(r.engine.balanceOf(p.protocolOwner) == r.engine.totalSupply(), "seed shares");
    }

    /// @dev Decimal-aware quote/stock ratio in Q128, then sqrt to Q96; no floating-point ticks.
    function initialSqrtPrice(uint256 price, uint8 ds, uint8 dq, bool quoteFirst) public pure returns (uint160) {
        require(price >= 0.01e18 && price <= 1_000_000e18 && ds <= 18 && dq <= 18, "price/decimals");
        uint256 denominator = 10 ** (18 + ds - dq);
        uint256 ratio = quoteFirst ? Math.mulDiv(1 << 128, denominator, price) : Math.mulDiv(1 << 128, price, denominator);
        uint256 sqrt = Math.sqrt(ratio) << 32;
        require(sqrt >= TickMath.MIN_SQRT_PRICE && sqrt < TickMath.MAX_SQRT_PRICE, "sqrt range");
        return uint160(sqrt);
    }
    function _create(string memory artifact, bytes memory args) private returns (address deployed) {
        bytes memory code = abi.encodePacked(vm.getCode(artifact), args);
        assembly ("memory-safe") { deployed := create(0, add(code, 32), mload(code)) }
        require(deployed.code.length != 0, "CREATE failed");
    }
    /// The hook's default mark age (25 h) is shorter than the mark's closed-session allowance (3 d), which would put
    /// every weekend on the max-fee fallback. Before the pool is bound this applies immediately (no timelock).
    function _hookMarkAgeCoversClosures(MintwareLiquidHook hook) private {
        (uint24 a, uint24 b, uint24 c, uint24 d, uint24 e, uint24 f,, bool g, bool h, uint24 i, uint24 j) = hook.liquidConfig();
        hook.proposeLiquidConfig(MintwareLiquidHook.LiquidConfig(a, b, c, d, e, f, uint32(3 days), g, h, i, j));
        (,,,,,, uint32 age,,,,) = hook.liquidConfig();
        require(age == 3 days, "hook mark age not applied");
    }
    function _hook(Inputs memory p, StockMark mark) private returns (MintwareLiquidHook) {
        bytes memory code = abi.encodePacked(vm.getCode("MintwareLiquidHook.sol:MintwareLiquidHook"),
            abi.encode(IPoolManager(MANAGER), p.marketOwner, p.guardian, IMarketAssetMark(address(mark))));
        // Existing installer/HookMiner CREATE2 path; reuse one buffer to bound simulation memory.
        bytes memory buf = abi.encodePacked(bytes1(0xff), FACTORY, bytes32(0), keccak256(code));
        for (uint256 i; i < 1_000_000; ++i) {
            assembly ("memory-safe") { mstore(add(buf, 53), i) }
            address predicted = address(uint160(uint256(keccak256(buf))));
            if (uint160(predicted) & 0x3fff != 0x2ac0 || predicted.code.length != 0) continue;
            require(predicted == HookMiner.computeAddress(FACTORY, i, code), "HookMiner mismatch");
            (bool ok,) = FACTORY.call(abi.encodePacked(bytes32(i), code));
            require(ok && predicted.code.length != 0, "hook CREATE2 failed");
            return MintwareLiquidHook(predicted);
        }
        revert("hook salt not found");
    }
}
