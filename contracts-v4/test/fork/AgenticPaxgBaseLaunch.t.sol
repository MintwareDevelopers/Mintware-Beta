// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {MWMarketValuation} from "../../src/lib/MWMarketValuation.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {MintwareMarketEngine} from "../../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {ChainlinkUsdRatioMarketMark, IAggregatorV3MarketFeed} from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";
interface DescribedFeed { function description() external view returns(string memory); }

/// @notice Real tokens and feeds; only balances and deployments are fork-local. No broadcast.
contract AgenticPaxgBaseLaunchTest is Test {
    using stdJson for string;
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;
    MintwareMarketEngine engine;
    ChainlinkUsdRatioMarketMark mark;
    IPoolManager manager;
    PoolKey key;
    address paxg;
    address usdc;
    uint64 maxAge;
    address alice = makeAddr("agentic-launch-alice");

    function setUp() public {
        if(bytes(vm.envOr("BASE_RPC_URL",string(""))).length==0) vm.skip(true,"BASE_RPC_URL is unset");
        vm.createSelectFork(vm.envString("BASE_RPC_URL"),68622085);
        string memory json=vm.readFile(string.concat(vm.projectRoot(),"/contracts-v4/test/fork/AgenticPaxgBaseLaunch.json"));
        assertEq(block.chainid,json.readUint(".chainId"));
        assertEq(json.readString(".engineKind"),"hookless");
        paxg=json.readAddress(".asset.address"); usdc=json.readAddress(".quote.address");
        assertGt(paxg.code.length,0); assertGt(usdc.code.length,0);
        assertEq(IERC20Metadata(paxg).symbol(),"PAXG"); assertEq(IERC20Metadata(paxg).decimals(),18);
        assertEq(IERC20Metadata(usdc).symbol(),"USDC"); assertEq(IERC20Metadata(usdc).decimals(),6);
        address assetFeed=json.readAddress(".mark.assetFeed"); address quoteFeed=json.readAddress(".mark.quoteFeed");
        address sequencer=json.readAddress(".mark.sequencerFeed");
        assertEq(DescribedFeed(assetFeed).description(),"PAXG / USD");
        assertEq(DescribedFeed(quoteFeed).description(),"USDC / USD");
        assertEq(DescribedFeed(sequencer).description(),"L2 Sequencer Uptime Status Feed");
        mark=new ChainlinkUsdRatioMarketMark(paxg,usdc,assetFeed,quoteFeed,sequencer,uint64(json.readUint(".mark.gracePeriod")));
        (uint256 price,)=mark.latestMark();
        manager=IPoolManager(json.readAddress(".poolManager")); assertGt(address(manager).code.length,0);
        key=PoolKey(Currency.wrap(json.readAddress(".currency0")),Currency.wrap(json.readAddress(".currency1")),uint24(json.readUint(".pool.fee")),int24(json.readInt(".pool.tickSpacing")),IHooks(address(0)));
        (uint160 sqrtPrice,,,)=manager.getSlot0(key.toId());
        // PAXG raw / USDC raw = 1e30 / priceWad. Initialize only in the local fork if absent.
        if(sqrtPrice==0) manager.initialize(key,uint160(Math.sqrt(Math.mulDiv(1e30,1<<192,price))));
        MintwareMarketLifecycleModule module=new MintwareMarketLifecycleModule();
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager=address(manager); c.poolKey=key; c.quoteAsset=usdc; c.nonQuoteMark=address(mark);
        c.lifecycleModule=address(module); c.policy = address(new MintwareMarketPolicy(address(this))); c.initialOwner=address(this);
        c.tickLower=int24(json.readInt(".pool.tickLower")); c.tickUpper=int24(json.readInt(".pool.tickUpper"));
        maxAge=uint64(json.readUint(".mark.maxAge")); c.maxMarkAge=maxAge;
        c.principalCap=vm.parseUint(json.readString(".principalCap")); c.minInitialContribution=vm.parseUint(json.readString(".minimumInitialContribution"));
        c.maxSpotMarkDeviationBps=uint16(json.readUint(".maxSpotMarkDeviationBps")); c.maxPositionBps=uint16(json.readUint(".maxPositionBps"));
        c.recenterEdgeTicks=int24(json.readInt(".recenterEdgeTicks")); c.maxRecenterTickMove=int24(json.readInt(".maxRecenterTickMove")); c.recenterCooldown=uint64(json.readUint(".recenterCooldown"));
        // Concrete production engine: do not bypass its pinned lifecycle code hash with a harness.
        engine=new MintwareMarketEngine(c);
        engine.configureAdapters(address(new MintwareIdleYieldAdapter(usdc,address(engine),address(this),type(uint256).max)),address(new MintwareIdleYieldAdapter(paxg,address(engine),address(this),type(uint256).max)));
        engine.setGuardian(address(this)); engine.activate();
        deal(usdc,alice,2000e6); deal(paxg,alice,0.5e18);
        vm.startPrank(alice); IERC20Metadata(usdc).approve(address(engine),type(uint256).max); IERC20Metadata(paxg).approve(address(engine),type(uint256).max); vm.stopPrank();
    }
    function test_mark_matches_real_ratio() public view {
        (,int256 assetAnswer,,,)=mark.assetUsdFeed().latestRoundData();
        (,int256 quoteAnswer,,,)=mark.quoteUsdFeed().latestRoundData();
        (uint256 price,uint64 updated)=mark.latestMark();
        assertEq(price,uint256(assetAnswer)*1e18/uint256(quoteAnswer));
        assertLe(block.timestamp-updated,maxAge);
    }
    function test_deposit_withdraw_round_trip() public {
        vm.prank(alice);uint256 shares=engine.deposit(2000e6,0.5e18,1);
        vm.prank(alice);(uint256 burned,uint256 out0,uint256 out1)=engine.withdraw(shares,alice,2000e6,0.5e18);
        assertEq(burned,shares);assertEq(out0,2000e6);assertEq(out1,0.5e18);assertEq(engine.balanceOf(alice),0);
    }
    function test_swap_and_withdraw() public {
        vm.prank(alice);uint256 shares=engine.deposit(2000e6,0.5e18,1);
        engine.deployLiquidity(800e6,0.2e18,false,0,0,0,1);
        assertGt(engine.positionLiquidity(),0);
        PoolSwapTest router=new PoolSwapTest(manager);
        deal(usdc,address(this),10e6);IERC20Metadata(usdc).approve(address(router),10e6);
        uint256 beforePaxg=IERC20Metadata(paxg).balanceOf(address(this));
        router.swap(key,SwapParams(true,-int256(10e6),TickMath.MIN_SQRT_PRICE+1),PoolSwapTest.TestSettings(false,false),bytes(""));
        assertGt(IERC20Metadata(paxg).balanceOf(address(this)),beforePaxg);
        vm.prank(alice);(uint256 burned,uint256 out0,uint256 out1)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);assertGt(out0,0);assertGt(out1,0);
    }
    function test_three_hour_feed_allows_pricing() public {
        assertEq(maxAge,90000);
        (,uint64 updated)=mark.latestMark();
        vm.warp(uint256(updated)+3 hours);
        (uint256 price,uint64 observed)=mark.latestMark();
        assertGt(price,0); assertEq(block.timestamp-observed,3 hours);
        vm.prank(alice); assertGt(engine.deposit(100e6,0,1),0);
        assertGt(engine.totalNav(),0);
    }
    function test_exact_max_age_allows_pricing() public {
        (,uint64 updated)=mark.latestMark();
        vm.warp(uint256(updated)+maxAge);
        vm.prank(alice); assertGt(engine.deposit(100e6,0,1),0);
    }
    function test_stale_feed_blocks_pricing() public {
        assertEq(maxAge,90000);
        (,uint64 updated)=mark.latestMark();
        vm.warp(uint256(updated)+maxAge+1);
        // The mark reports the old timestamp; the engine enforces max age.
        vm.expectRevert(MWMarketValuation.StaleMark.selector);engine.totalNav();
        vm.prank(alice);vm.expectRevert(MWMarketValuation.StaleMark.selector);engine.deposit(100e6,0,1);
    }
}
