// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Vm} from "forge-std/Vm.sol";
import {Test} from "forge-std/Test.sol";
import {MintwareRwaAppraisalHook as Hook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {IMarketAssetMark} from "../../src/vaults/IMarketAssetMark.sol";
import {ChainlinkUsdRatioMarketMark} from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";
import {MintwareMarketEngine} from "../../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {LiquidHookDeployment} from "../rwa/LiquidHookDeployment.sol";
import {OwnedIssuerToken} from "../rwa/OwnedPoolFixtures.sol";
import {LiquidFeedFixture} from "../rwa/LiquidHook.t.sol";
interface LiquidDescribedFeed { function description() external view returns(string memory); }

/// @dev Only connects to nodes started by t27-liquid-fork.mjs on 127.0.0.1. No broadcast path.
abstract contract LiquidForkProof is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;
    Hook hook;
    ChainlinkUsdRatioMarketMark mark;
    MintwareMarketEngine engine;
    MintwareMarketPolicy policy;
    IPoolManager manager;
    PoolKey key;
    PoolSwapTest router;
    address asset;
    address quote;
    address alice = address(0xA11CE);
    uint256 shares;
    event Swap(PoolId indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee);
    function sepolia() internal pure virtual returns(bool);
    function setUp() public {
        string memory url=vm.envOr(sepolia()?"T27_SEPOLIA_FORK_URL":"T27_BASE_FORK_URL",string(""));
        if(bytes(url).length==0) vm.skip(true,"not run in sandbox: local T27 fork URL unset; use scripts/agentic/t27-liquid-fork.mjs");
        bytes memory prefix=bytes("http://127.0.0.1:"); bytes memory u=bytes(url);
        require(u.length>prefix.length,"local fork only");
        for(uint256 i;i<prefix.length;++i) require(u[i]==prefix[i],"local fork only");
        for(uint256 i=prefix.length;i<u.length;++i) require(u[i]>=0x30&&u[i]<=0x39,"local port only");
        vm.createSelectFork(url); require(block.chainid==31337,"local anvil chain only");
        address aFeed; address qFeed; address seq;
        if(sepolia()) {
            manager=IPoolManager(0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408);
            quote=0x036CbD53842c5426634e7929541eC2318f3dCF7e;
            // Explicit synthetic PAXG stand-in and synthetic feeds on the real Sepolia manager/USDC.
            asset=address(new OwnedIssuerToken(18,false));
            LiquidFeedFixture a=new LiquidFeedFixture();a.set(4000e8);aFeed=address(a);
            qFeed=address(new LiquidFeedFixture()); LiquidFeedFixture s=new LiquidFeedFixture();s.set(0);seq=address(s);
        } else {
            manager=IPoolManager(0x498581fF718922c3f8e6A244956aF099B2652b2b);
            asset=0xe904AEA5E1b110c9174728fA2efFc8aeD19E98Ef;
            quote=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
            aFeed=0xd49c546D32D5472a7F7704EC183128512a1B2fcb;
            qFeed=0x7e860098F58bBFC8648a4311b374B1D669a2bc6B;
            seq=0xBCF85224fc0756B9Fa45aA7892530B47e10b6433;
            assertEq(IERC20Metadata(asset).symbol(),"PAXG");
            assertEq(LiquidDescribedFeed(aFeed).description(),"PAXG / USD");
            assertEq(LiquidDescribedFeed(qFeed).description(),"USDC / USD");
            assertEq(LiquidDescribedFeed(seq).description(),"L2 Sequencer Uptime Status Feed");
        }
        assertGt(address(manager).code.length,0);assertEq(IERC20Metadata(quote).decimals(),6);assertEq(IERC20Metadata(asset).decimals(),18);
        mark=new ChainlinkUsdRatioMarketMark(asset,quote,aFeed,qFeed,seq,3600);
        Hook.Config memory cfg=Hook.Config(500,1500,1000,3600,30 days,3000,10000,2000,7 days);
        bytes memory code=vm.getCode("MintwareRwaAppraisalHook.sol:MintwareRwaAppraisalHook");
        bytes memory args=abi.encode(manager,address(this),address(this),address(this),cfg,Hook.Mode.Liquid,mark);
        hook=Hook(LiquidHookDeployment.deploy(code,args));
        (bool fresh,int24 t)=hook.liquidReference();assertTrue(fresh);
        key=PoolKey(Currency.wrap(asset<quote?asset:quote),Currency.wrap(asset<quote?quote:asset),0x800000,60,IHooks(address(hook)));
        manager.initialize(key,TickMath.getSqrtPriceAtTick(t));
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager=address(manager);c.poolKey=key;c.quoteAsset=quote;c.nonQuoteMark=address(mark);
        c.lifecycleModule=address(new MintwareMarketLifecycleModule());policy=new MintwareMarketPolicy(address(this));c.policy=address(policy);c.initialOwner=address(this);
        int24 aligned=t/60*60;c.tickLower=aligned-600;c.tickUpper=aligned+600;
        c.maxMarkAge=90000;c.principalCap=100000e6;c.minInitialContribution=1e6;c.maxSpotMarkDeviationBps=300;c.maxPositionBps=8000;
        c.recenterEdgeTicks=60;c.maxRecenterTickMove=600;c.recenterCooldown=3600;
        engine=new MintwareMarketEngine(c);
        address token0=Currency.unwrap(key.currency0);address token1=Currency.unwrap(key.currency1);
        engine.configureAdapters(address(new MintwareIdleYieldAdapter(token0,address(engine),address(this),type(uint256).max)),address(new MintwareIdleYieldAdapter(token1,address(engine),address(this),type(uint256).max)));
        engine.setGuardian(address(this));engine.activate();
        // Policy setup at an earlier fixture timestamp; all real feed observations stay unmodified.
        uint256 now_=vm.getBlockTimestamp();vm.warp(now_-48 hours);
        policy.configure(address(engine),0,1000,0);policy.configure(address(engine),1,uint160(address(0xFEE)),0);
        vm.warp(now_);policy.configure(address(engine),0,0,1);policy.configure(address(engine),1,0,1);
        deal(quote,alice,4000e6);deal(asset,alice,1e18);
        vm.startPrank(alice);IERC20Metadata(token0).approve(address(engine),type(uint256).max);IERC20Metadata(token1).approve(address(engine),type(uint256).max);
        shares=engine.deposit(token0==quote?4000e6:1e18,token1==asset?1e18:4000e6,1);vm.stopPrank();
        engine.deployLiquidity(token0==quote?1200e6:0.3e18,token1==asset?0.3e18:1200e6,false,0,0,0,1);
        router=new PoolSwapTest(manager);
        deal(quote,address(this),1000e6);deal(asset,address(this),1e18);
        IERC20Metadata(token0).approve(address(router),type(uint256).max);IERC20Metadata(token1).approve(address(router),type(uint256).max);
    }
    function _trade(bool direction,uint256 input,uint24 expected) internal {
        vm.recordLogs();
        router.swap(key,SwapParams(direction,-int256(input),direction?TickMath.MIN_SQRT_PRICE+1:TickMath.MAX_SQRT_PRICE-1),PoolSwapTest.TestSettings(false,false),"");
        Vm.Log[] memory logs=vm.getRecordedLogs();bool found;
        for(uint256 i;i<logs.length;++i) if(logs[i].emitter==address(manager)&&logs[i].topics[0]==keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)")) {
            (,,,,,uint24 fee)=abi.decode(logs[i].data,(int128,int128,uint160,uint128,int24,uint24));assertEq(fee,expected);found=true;
        }
        assertTrue(found,"actual manager swap fee event");
    }
    function test_liquid_fork_fees_harvest_and_exit() public {
        // Quote buys asset: pushes price away from the reference, then the opposite trade returns toward it.
        bool quote0=Currency.unwrap(key.currency0)==quote;
        (uint24 initial,,)=hook.liquidFeeState(quote0);assertEq(initial,3000);_trade(quote0,10e6,initial);
        (uint24 toward,,)=hook.liquidFeeState(!quote0);assertEq(toward,500);_trade(!quote0,1e14,toward);
        (uint256 gross0,uint256 gross1)=engine.harvest();assertGt(gross0+gross1,0);
        assertEq(engine.feesOwed0(),gross0/10);assertEq(engine.feesOwed1(),gross1/10);
        (,uint64 at)=mark.latestMark();vm.warp(uint256(at)+90001);
        (uint24 stale,bool fresh,bool blocked)=hook.liquidFeeState(quote0);assertEq(stale,50000);assertFalse(fresh);assertFalse(blocked);
        _trade(quote0,1e6,50000);
        vm.prank(alice);(uint256 burned,uint256 out0,uint256 out1)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);assertGt(out0,0);assertGt(out1,0);
        assertEq(engine.balanceOf(alice),0);engine.claimFees();
        assertGt(IERC20Metadata(quote).balanceOf(address(0xFEE)),0);
    }
}
contract LiquidBaseForkTest is LiquidForkProof { function sepolia() internal pure override returns(bool) {return false;} }
contract LiquidSepoliaForkTest is LiquidForkProof { function sepolia() internal pure override returns(bool) {return true;} }
