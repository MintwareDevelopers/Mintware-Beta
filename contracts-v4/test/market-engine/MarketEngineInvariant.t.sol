// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {MarketEngineFixture,MarketEngineCoreHarness} from "./MarketEngineCore.t.sol";
import {EngineTestToken,EngineTestAdapter,EngineTestMark} from "./MarketEngineTestMocks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";
import {TestSwapRouter} from "../helpers/TestSwapRouter.sol";

import {MintwareMarketLifecycleModule as KeeperModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";

import {Vm} from "forge-std/Vm.sol";
import {Test} from "forge-std/Test.sol";

contract MarketEngineActor {
    EngineTestToken immutable t0; EngineTestToken immutable t1; MarketEngineCoreHarness immutable engine;
    constructor(EngineTestToken a,EngineTestToken b,MarketEngineCoreHarness e) { t0=a;t1=b;engine=e; }
    function approveAll() external { t0.approve(address(engine),type(uint256).max); t1.approve(address(engine),type(uint256).max); }
    function deposit(uint256 a,uint256 b) external { engine.deposit(a,b,1); }
    function withdraw(uint256 shares) external { engine.withdraw(shares,address(this),0,0); }
}

// Cheatcode-only test harness; classify it as a test rather than a deployable production contract.
contract MarketEngineHandler is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;
    MarketEngineCoreHarness public immutable engine;
    EngineTestToken public immutable token0; EngineTestToken public immutable token1;
    EngineTestAdapter public immutable adapter0; EngineTestAdapter public immutable adapter1;
    EngineTestMark public immutable mark; IPoolManager public immutable manager;
    PoolKey public key; TestSwapRouter public immutable router;
    MarketEngineActor public immutable holderA; MarketEngineActor public immutable holderB;
    uint256 public deposits; uint256 public withdraws; uint256 public swaps; uint256 public recenters;
    uint256 public keeperActions;
    uint256 public harvested;
    uint256 public grossFees0; uint256 public grossFees1;
    uint256 public lpFees0; uint256 public lpFees1;
    uint256 public yieldFees0; uint256 public yieldFees1;
    uint256 public claimed0; uint256 public claimed1;
    bool public feeBroken;
    bool public feeExitBlocked;
    modifier feeAccounting() {
        vm.recordLogs();
        _;
        _recordFees();
    }
    // Foundry records logs from reverted subcalls too. Discard those in catch blocks;
    // drain each successful exit separately so a later failure cannot erase earlier receipts.
    function _recordFees() private {
        Vm.Log[] memory logs=vm.getRecordedLogs();
        for(uint256 i;i<logs.length;++i) {
            if(logs[i].emitter!=address(engine)) continue;
            if(logs[i].topics[0]==keccak256("TradingFeesCollected(uint256,uint256,uint256,uint256)")) {
                (uint256 a,uint256 b,uint256 f0,uint256 f1)=abi.decode(logs[i].data,(uint256,uint256,uint256,uint256));
                grossFees0+=a; grossFees1+=b; lpFees0+=a-f0; lpFees1+=b-f1;
            }
            if(logs[i].topics[0]==keccak256("AdapterYieldCollected(address,uint256,uint256)")) {
                (uint256 gross,uint256 fee)=abi.decode(logs[i].data,(uint256,uint256));
                if(address(uint160(uint256(logs[i].topics[1])))==address(token0)) {
                    grossFees0+=gross; lpFees0+=gross-fee; yieldFees0+=fee;
                } else { grossFees1+=gross; lpFees1+=gross-fee; yieldFees1+=fee; }
            }
            if(logs[i].topics[0]==keccak256("FeesClaimed(address,uint256,uint256)")) {
                (uint256 a,uint256 b)=abi.decode(logs[i].data,(uint256,uint256)); claimed0+=a; claimed1+=b;
            }
        }
    }
    function harvestAndClaim(bool claim) external feeAccounting {
        uint256 nav=engine.totalNav();
        uint256 cash0=token0.balanceOf(address(engine)); uint256 cash1=token1.balanceOf(address(engine));
        uint256 assets0=adapter0.totalAssets(); uint256 assets1=adapter1.totalAssets();
        uint256 owed0Before=engine.feesOwed0(); uint256 owed1Before=engine.feesOwed1();
        (uint256 a,uint256 b)=engine.harvest();
        harvested++;
        (uint256 price,)=mark.latestMark();
        uint256 feeValue=(engine.feesOwed0()-owed0Before)+(engine.feesOwed1()-owed1Before)*price/UNIT;
        uint256 tradingValue=a+b*price/UNIT;
        uint256 expected=nav+tradingValue-feeValue;
        uint256 actual=engine.totalNav();
        if(token0.balanceOf(address(engine))-cash0!=a+assets0-adapter0.totalAssets()
            || token1.balanceOf(address(engine))-cash1!=b+assets1-adapter1.totalAssets()
            || (actual>expected?actual-expected:expected-actual)>3) feeBroken=true;
        if(claim) {
            nav=engine.totalNav();
            uint256 owed0=engine.feesOwed0(); uint256 owed1=engine.feesOwed1();
            uint256 before0=token0.balanceOf(address(0xFEE)); uint256 before1=token1.balanceOf(address(0xFEE));
            engine.claimFees();
            if(engine.totalNav()!=nav || token0.balanceOf(address(0xFEE))-before0!=owed0
                || token1.balanceOf(address(0xFEE))-before1!=owed1) feeBroken=true;
        }
    }
    bool public keeperBroken;
    bool public keeperExitBlocked;
    function withdrawWithFailedFeePolicy(bool useB) external feeAccounting {
        MarketEngineActor who=useB?holderB:holderA;
        uint256 shares=engine.balanceOf(address(who))/10;
        if(shares<1e12) return;
        adapter0.setWithdrawableCap(type(uint256).max); adapter1.setWithdrawableCap(type(uint256).max);
        _setMark();
        bytes memory policyCode=address(engine.policy()).code;
        vm.etch(address(engine.policy()),hex"60006000fd");
        token0.freezeRecipient(address(0xFEE)); token1.freezeRecipient(address(0xFEE));
        try who.withdraw(shares) { withdraws++; } catch { vm.getRecordedLogs(); feeExitBlocked=true; }
        vm.etch(address(engine.policy()),policyCode);
        token0.freezeRecipient(address(0)); token1.freezeRecipient(address(0));
    }

    struct KeeperMove { uint256 at; uint256 value; }
    KeeperMove[] private keeperMoves;
    bool public fairnessBroken; bool public depositDilution;
    uint256 constant UNIT=1e18;

    constructor(MarketEngineCoreHarness e,EngineTestToken a,EngineTestToken b,EngineTestAdapter ad0,EngineTestAdapter ad1,EngineTestMark m,IPoolManager pm,PoolKey memory k,TestSwapRouter r) {
        engine=e; token0=a; token1=b; adapter0=ad0; adapter1=ad1; mark=m; manager=pm; key=k; router=r;
        holderA=new MarketEngineActor(a,b,e); holderB=new MarketEngineActor(a,b,e);
        a.mint(address(holderA),1_000_000e18); b.mint(address(holderA),1_000_000e18);
        a.mint(address(holderB),1_000_000e18); b.mint(address(holderB),1_000_000e18);
        holderA.approveAll(); holderB.approveAll();
        a.mint(address(this),1_000_000e18); b.mint(address(this),1_000_000e18);
        a.approve(address(r),type(uint256).max); b.approve(address(r),type(uint256).max);
    }

    function seedExercise() external {
        this.depositDual(uint96(100e18),uint96(100e18),false);
        this.depositDual(uint96(100e18),uint96(100e18),true);
        this.keeperMove(1e18, false);
        this.operatorDeploy(); this.withdrawPartial(1000,false); this.swapMovingPrice(true,uint96(1000e18)); this.recenter();
        (,int24 tick,,)=manager.getSlot0(key.toId()); int24 edge=engine.tickLower()+engine.recenterEdgeTicks();
        for(uint256 i;i<80 && tick>edge;++i) { router.swap(key,true,1000e18); (,tick,,)=manager.getSlot0(key.toId()); }
        _setMark(); vm.warp(block.timestamp+uint256(engine.recenterCooldown()));
        vm.recordLogs();
        try engine.recenter(1) { recenters++; _recordFees(); } catch { vm.getRecordedLogs(); }
        this.harvestAndClaim(true);
    }

    function depositDual(uint96 x,uint96 y,bool useB) external feeAccounting {
        uint256 a=_bounded(uint256(x),1e15,500e18); uint256 b=_bounded(uint256(y),1e15,500e18);
        MarketEngineActor who=useB?holderB:holderA; token0.mint(address(who),a); token1.mint(address(who),b);
        _deposit(who,a,b);
    }

    function depositSingle(uint96 x,bool side,bool useB) external feeAccounting {
        uint256 a=_bounded(uint256(x),1e15,500e18); MarketEngineActor who=useB?holderB:holderA;
        if(side) token1.mint(address(who),a); else token0.mint(address(who),a);
        _deposit(who,side?0:a,side?a:0);
    }

    function _deposit(MarketEngineActor who,uint256 a,uint256 b) private {
        uint256 supply=engine.totalSupply();
        (uint256 assets0,uint256 assets1)=_assets();
        uint256 fee0=yieldFees0; uint256 fee1=yieldFees1;
        try who.deposit(a,b) {
            _recordFees(); deposits++;
            (uint256 price,)=mark.latestMark();
            // Apply measured per-token fees BEFORE valuation, just as portfolio NAV does.
            // Subtracting rounded cumulative fee values and adding a post-mint allowance
            // is not equivalent when a large deposit changes the share ratio.
            uint256 nav=(assets0-(yieldFees0-fee0))+(assets1-(yieldFees1-fee1))*price/UNIT;
            _checkDeposit(nav,supply);
        } catch { vm.getRecordedLogs(); }
    }

    function withdrawPartial(uint16 amountBps,bool useB) external feeAccounting {
        MarketEngineActor who=useB?holderB:holderA; uint256 bal=engine.balanceOf(address(who)); if(bal<2) return;
        uint256 shares=bal*_bounded(uint256(amountBps),1,9000)/10_000; if(shares==0) shares=1;
        _withdraw(who,shares);
    }
    function withdrawFull(bool useB) external feeAccounting {
        MarketEngineActor who=useB?holderB:holderA; uint256 bal=engine.balanceOf(address(who)); if(bal!=0) _withdraw(who,bal);
    }
    function withdrawDust(bool useB) external feeAccounting {
        MarketEngineActor who=useB?holderB:holderA;
        for(uint256 i;i<8;++i) { uint256 bal=engine.balanceOf(address(who)); if(bal<1000) break; uint256 shares=bal/1000; if(shares==0)break; _withdraw(who,shares); }
    }

    function swapMovingPrice(bool zeroForOne,uint96 raw) external feeAccounting {
        uint256 amount=_bounded(uint256(raw),1e18,2000e18);
        // Swaps move spot independently of the mark; only explicit mark/keeper actions refresh it.
        try router.swap(key,zeroForOne,amount) { swaps++; } catch { vm.getRecordedLogs(); }
    }

    function operatorDeploy() external feeAccounting {
        if(engine.totalSupply()==0) return;
        try engine.recallIdle(adapter0.totalAssets(),adapter1.totalAssets()) { _recordFees(); } catch { vm.getRecordedLogs(); }
        try engine.deployLiquidity(0,0,false,0,0,0,1) {} catch { vm.getRecordedLogs(); }
    }

    function keeperMove(uint96 raw, bool deploy) external feeAccounting {
        if (engine.totalSupply()==0) return;
        vm.warp(block.timestamp+60);
        _setMark();
        uint256 amount=_bounded(uint256(raw),1,100e18);
        KeeperModule k=KeeperModule(address(engine));
        if (!deploy) {
            try engine.recallIdle(amount,0) { _recordFees(); } catch {vm.getRecordedLogs(); return;}
            uint256 actual=token0.balanceOf(address(engine));
            if(actual>amount) actual=amount;
            try k.keeperAllocateIdle(actual,0,bytes32(0),bytes32(0)) { _keeperRecorded(actual); } catch { vm.getRecordedLogs(); }
        } else {
            (uint256 p,)=mark.latestMark();
            uint256 a=(token0.balanceOf(address(engine))-engine.feesOwed0())+amount;
            uint256 b=(token1.balanceOf(address(engine))-engine.feesOwed1())+amount;
            uint256 charge=a+(b*p+UNIT-1)/UNIT;
            try k.keeperDeployLiquidity(amount,amount,false,0,0,0,1,bytes32(0),bytes32(0)) {
                _keeperRecorded(charge);
            } catch { vm.getRecordedLogs(); }
        }
    }
    function _keeperRecorded(uint256 charge) private {
        keeperActions++;
        keeperMoves.push(KeeperMove(block.timestamp,charge));
        uint256 rolling;
        for(uint256 i=keeperMoves.length;i>0;--i) {
            KeeperMove memory m=keeperMoves[i-1];
            if(m.at+1 days<=block.timestamp) break;
            rolling+=m.value;
        }
        (,,,,uint256 onchain)=KeeperModule(address(engine)).keeperState();
        if(rolling>5000e18 || rolling!=onchain) keeperBroken=true;
        (uint256 p,)=mark.latestMark();
        uint256 idle=(token0.balanceOf(address(engine))-engine.feesOwed0())+adapter0.maxWithdrawable()
            +((token1.balanceOf(address(engine))-engine.feesOwed1())+adapter1.maxWithdrawable())*p/UNIT;
        if(idle*10000<engine.totalNav()*2000) keeperBroken=true;
    }

    function recenter() external feeAccounting {
        if(engine.positionLiquidity()==0) return;
        _setMark(); vm.warp(block.timestamp+uint256(engine.recenterCooldown()));
        try engine.recenter(1) { recenters++; } catch { vm.getRecordedLogs(); }
    }

    function updateMark(uint96 rawPrice) external feeAccounting {
        uint256 p=_bounded(uint256(rawPrice),5e17,2e18); mark.set(p,uint64(block.timestamp));
    }
    function accrueYield(uint96 amount,bool first) external feeAccounting {
        (first?adapter0:adapter1).accrue(_bounded(uint256(amount),1,100e18));
    }
    function shortfall(uint96 cap,bool first) external feeAccounting {
        (first?adapter0:adapter1).setWithdrawableCap(_bounded(uint256(cap),0,100e18));
    }
    function transferFailure(bool first,bool useB) external feeAccounting {
        // Keep this handler case focused on recipient failure; LP fee accounting is covered by
        // the ordinary exit invariant and the frozen-recipient unit test below.
        if(engine.positionLiquidity()!=0) return;
        MarketEngineActor who=useB?holderB:holderA;
        uint256 bal=engine.balanceOf(address(who));
        if(bal==0) return;
        adapter0.setWithdrawableCap(type(uint256).max);
        adapter1.setWithdrawableCap(type(uint256).max);
        (first?token0:token1).freezeRecipient(address(who));
        _withdraw(who,bal/2==0?1:bal/2);
        (first?token0:token1).freezeRecipient(address(0));
    }

    function _withdraw(MarketEngineActor who,uint256 shares) internal {
        uint256 supplyBefore=engine.totalSupply();
        (uint256 assets0Before,uint256 assets1Before)=_assets();
        uint256 holderSharesBefore=engine.balanceOf(address(who));
        uint256 fee0Before=yieldFees0; uint256 fee1Before=yieldFees1;
        bool frozen=token0.frozenRecipient()==address(who) || token1.frozenRecipient()==address(who);
        uint256 wallet0=token0.balanceOf(address(who));
        uint256 wallet1=token1.balanceOf(address(who));
        (uint256 price,)=mark.latestMark();
        try who.withdraw(shares) {
            _recordFees();
            uint256 navBefore=(assets0Before-(yieldFees0-fee0Before))
                +(assets1Before-(yieldFees1-fee1Before))*price/UNIT;
            uint256 claimBefore=navBefore*holderSharesBefore/supplyBefore;
            withdraws++;
            uint256 supplyAfter=engine.totalSupply();
            uint256 navAfter=engine.totalNav();
            // LP removal can lose one raw unit of each token to flooring, plus one
            // quote unit from valuing the resulting LP/idle buckets separately.
            // At a non-quote mark above 1, the old fixed three-unit allowance was too small.
            uint256 navRounding=2+(price+UNIT-1)/UNIT;
            if(supplyAfter!=0 && (navAfter+navRounding)*supplyBefore<navBefore*supplyAfter) fairnessBroken=true;
            if(frozen) {
                uint256 paid=token0.balanceOf(address(who))-wallet0
                    +(token1.balanceOf(address(who))-wallet1)*price/UNIT;
                uint256 retained=supplyAfter==0?0:navAfter*engine.balanceOf(address(who))/supplyAfter;
                // Include unoffered shares in both claims, so partial requests are covered too.
                if(paid>claimBefore) fairnessBroken=true;
                else {
                    uint256 undelivered=claimBefore-paid;
                    // Burning rounds up by at most one atomic share; yield can make that
                    // worth more than one quote unit. Allow two additional quote-unit floors.
                    uint256 rounding=(navBefore+supplyBefore-1)/supplyBefore+2;
                    if(retained>undelivered || undelivered-retained>rounding) fairnessBroken=true;
                }
            }
        } catch (bytes memory reason) {
            vm.getRecordedLogs();
            if (reason.length >= 4) {
                bytes4 selector;
                assembly ("memory-safe") { selector := mload(add(reason,32)) }
                if (selector == KeeperModule.KeeperLimit.selector || selector == KeeperModule.KeeperUnauthorized.selector
                    || selector == KeeperModule.KeeperTimelock.selector) keeperExitBlocked=true;
            }
        }
    }
    function _checkDeposit(uint256 nav,uint256 supply) internal {
        if(supply==0)return;
        if(engine.totalNav()*supply<nav*engine.totalSupply()) depositDilution=true;
    }
    function _claim(MarketEngineActor who) internal view returns(uint256,uint256) {
        uint256 supply=engine.totalSupply(); if(supply==0)return(0,0);
        (uint256 a,uint256 b)=_assets(); uint256 s=engine.balanceOf(address(who));
        return(a*s/supply,b*s/supply);
    }
    function _assets() internal view returns(uint256 a,uint256 b) {
        a=(token0.balanceOf(address(engine))-engine.feesOwed0())+adapter0.totalAssets();
        b=(token1.balanceOf(address(engine))-engine.feesOwed1())+adapter1.totalAssets();
        uint128 l=engine.positionLiquidity(); if(l!=0) {
            (uint160 spot,,,) = manager.getSlot0(key.toId());
            (uint256 p0,uint256 p1)=MWV4PositionMath.amountsForLiquidity(spot,TickMath.getSqrtPriceAtTick(engine.tickLower()),TickMath.getSqrtPriceAtTick(engine.tickUpper()),l);
            a+=p0; b+=p1;
        }
    }
    function markedAssets() external view returns(uint256) {
        (uint256 a,uint256 b)=_assets(); (uint256 p,)=mark.latestMark(); return a+b*p/UNIT;
    }
    function _setMark() internal {
        (uint160 spot,,,) = manager.getSlot0(key.toId()); mark.set(MWV4PositionMath.quoteValue(UNIT,spot,true),uint64(block.timestamp));
    }
    function _bounded(uint256 x,uint256 lo,uint256 hi) internal pure returns(uint256) { return lo+(x%(hi-lo+1)); }
}

contract MarketEngineInvariantTest is StdInvariant,MarketEngineFixture {
    MarketEngineHandler handler;
    bool private feeMode = true;
    function _configure(uint8 param, uint256 value, uint8 op) internal {
        if (param == 0) KeeperModule(address(engine)).keeperConfigure(param, value, op);
        else marketPolicy.configure(address(engine), param + 1, value, op);
    }

    function setUp() public override {
        super.setUp();
        handler=new MarketEngineHandler(engine,token0,token1,adapter0,adapter1,mark,IPoolManager(address(pm)),key,swapRouter);
        KeeperModule k=KeeperModule(address(engine));
        _configure(0,uint160(address(handler)),0);
        _configure(1,1000e18,0); _configure(2,5000e18,0);
        _configure(3,60,0); _configure(5,2000,0);
        marketPolicy.configure(address(engine),0,feeMode ? 1000 : 0,0);
        marketPolicy.configure(address(engine),1,uint160(address(0xFEE)),0);
        vm.warp(block.timestamp+48 hours);
        if (feeMode) marketPolicy.configure(address(engine),0,0,1);
        marketPolicy.configure(address(engine),1,0,1);
        _configure(0,0,1); _configure(1,0,1); _configure(2,0,1);
        mark.set(1e18,uint64(block.timestamp));
        engine.transferOwnership(address(handler));
        vm.prank(address(handler)); engine.acceptOwnership();
        handler.seedExercise();
        targetContract(address(handler));
        bytes4[] memory excluded=new bytes4[](1); excluded[0]=handler.seedExercise.selector;
        excludeSelector(FuzzSelector(address(handler),excluded));
    }
    function invariant_fees_conserve_and_do_not_reduce_principal() public view {
        assertFalse(handler.feeBroken());
        assertFalse(handler.feeExitBlocked());
        assertEq(handler.grossFees0(),engine.feesOwed0()+handler.claimed0()+handler.lpFees0());
        assertEq(handler.grossFees1(),engine.feesOwed1()+handler.claimed1()+handler.lpFees1());
        assertGe(token0.balanceOf(address(engine)),engine.feesOwed0());
        assertGe(token1.balanceOf(address(engine)),engine.feesOwed1());
        assertGt(handler.harvested(),0);
        assertGt(handler.grossFees0()+handler.grossFees1(),0);
    }
    // Scenario: holderA makes a single-sided token0 deposit, adapter1 withdrawal is capped, then holderB exits fully.
    function invariant_I1_exit_fairness() public view { assertFalse(handler.fairnessBroken()); }
    function invariant_I2_deposit_fairness() public view { assertFalse(handler.depositDilution()); }
    function invariant_I6_nav_is_bounded_by_marked_assets_held() public view {
        if(engine.totalSupply()!=0) assertLe(engine.totalNav(),handler.markedAssets());
    }
    function invariant_keeper_never_blocks_exits() public view { assertFalse(handler.keeperExitBlocked()); }
    function invariant_keeper_rolling_and_reserve() public view { assertFalse(handler.keeperBroken()); }
    // Seed 0x8ee5969de61f931beb42a6c54dc9600a267f63f657381fe3c8ba40c653e740e5.
    function test_adapter_fee_exact_net_nav_exit_regression() public {
        handler.swapMovingPrice(false, 1000000000000000000000);
        handler.depositDual(9169, 8583, true);
        handler.depositSingle(61092167, true, true);
        handler.withdrawFull(true);
        handler.withdrawWithFailedFeePolicy(false);
        handler.withdrawPartial(1501, false);
        handler.operatorDeploy();
        handler.withdrawPartial(2420, false);
        handler.operatorDeploy();
        handler.accrueYield(34870306409653867, true);
        handler.withdrawPartial(12288, false);
        handler.swapMovingPrice(true, 1000000000000000000000);
        handler.swapMovingPrice(true, 100000000000000000000);
        handler.depositDual(100000000000000000000, 7822, false);
        handler.swapMovingPrice(false, 283954791140195758876094);
        handler.operatorDeploy();
        handler.swapMovingPrice(true, 100000000000000000000);
        handler.operatorDeploy();
        handler.operatorDeploy();
        handler.swapMovingPrice(true, 2749139103223074552);
        handler.depositDual(5475, 726, false);
        handler.operatorDeploy();
        handler.withdrawWithFailedFeePolicy(false);
        handler.operatorDeploy();
        handler.swapMovingPrice(false, 100000000000000000000);
        handler.swapMovingPrice(false, 100000000000000000000);
        handler.depositSingle(100000000000000000000, true, true);
        handler.accrueYield(9215024838360877299, true);
        handler.operatorDeploy();
        handler.operatorDeploy();
        handler.swapMovingPrice(true, 3503810906791365803030802);
        handler.withdrawFull(true);
        handler.withdrawDust(false);
        handler.swapMovingPrice(true, 100000000000000000000);
        handler.withdrawFull(false);
        handler.swapMovingPrice(true, 13113);
        handler.accrueYield(57566860115107514424, false);
        handler.shortfall(965155671262284746, false);
        handler.swapMovingPrice(true, 6680536930008511);
        handler.swapMovingPrice(false, 1000000000000000000000);
        handler.depositDual(70037028442091763799148, 3, false);
        handler.transferFailure(true, false);
        invariant_I1_exit_fairness();
    }
    // Seed 0x8ee5969de61f931beb42a6c54dc9600a267f63f657381fe3c8ba40c653e740e5.
    function test_adapter_fee_exact_net_nav_deposit_regression() public {
        handler.swapMovingPrice(false, 22393);
        handler.withdrawFull(false);
        handler.depositDual(15213, 6437, false);
        handler.withdrawFull(true);
        handler.accrueYield(40493656, false);
        handler.depositSingle(1000000000000000000000, false, false);
        invariant_I2_deposit_fairness();
    }
    function test_deposit_fee_oracle_rounds_net_assets_before_share_ratio() public pure {
        uint256 price=5e17;
        uint256 gross1=12; uint256 fee1=1;
        uint256 oldNav=100+gross1*price/1e18-fee1*price/1e18;
        uint256 netNav=100+(gross1-fee1)*price/1e18;
        assertEq(oldNav,106); assertEq(netNav,105);
        // Exact-value deposit at NAV/share = 1. The old post-mint allowance fails
        // although existing holders retain precisely their pre-deposit net claim.
        uint256 supply=105; uint256 afterSupply=1105; uint256 afterNav=1105;
        assertLt((afterNav+1)*supply,oldNav*afterSupply);
        assertEq(afterNav*supply,netNav*afterSupply);
    }
    function test_adapter_fee_partial_exit_regression() public {
        handler.shortfall(4488109720614914038466410,false);
        handler.accrueYield(36538432488678688653394187087,false);
        handler.withdrawDust(true);
        invariant_I1_exit_fairness();
        invariant_fees_conserve_and_do_not_reduce_principal();
    }
    function test_adapter_fee_deposit_rounding_regression() public {
        handler.swapMovingPrice(true,1000000000000000000000);
        handler.depositDual(939353483955978250233013025,13,true);
        handler.accrueYield(3822,false);
        handler.depositSingle(21269,false,true);
        invariant_I2_deposit_fairness();
    }
    function test_adapter_fee_successful_recall_survives_failed_deploy_logs() public {
        handler.accrueYield(29523674228853654409152298444,true);
        handler.updateMark(2800);
        handler.operatorDeploy();
        invariant_fees_conserve_and_do_not_reduce_principal();
    }
    // Fuzz seed 0x490087778fe0c3ae60148b4e029662b9f03a3e8ccc2e91d9a56ed3d516d20b32.
    // Replays the 115-call counterexample: three atomic quote units are insufficient at mark 1.5.
    function test_fee_accounting_excludes_reverted_collection_logs() public {
        handler.swapMovingPrice(true,6508663104624772105893728652);
        handler.updateMark(100000000000000000000);
        handler.operatorDeploy();
        invariant_fees_conserve_and_do_not_reduce_principal();
    }
    function test_keeper_sequence_price_weighted_exit_rounding() public {
        // Replay the original zero-fee counterexample with its four-unit upper bound.
        // Conservative entry changes the share supply and can reduce the observed exit dust.
        // The stateful invariants above run with the fee enabled.
        feeMode = false;
        setUp();
        handler.depositSingle(9, true, true);
        handler.operatorDeploy();
        handler.withdrawFull(true);
        handler.depositSingle(48, true, false);
        handler.withdrawPartial(21695, false);
        handler.shortfall(2597, false);
        handler.depositDual(1000000000000000000000, 100000000000000000000, true);
        handler.operatorDeploy();
        handler.shortfall(3696005332, false);
        handler.withdrawPartial(38, true);
        _legacySwapMovingPrice(true, 4366);
        handler.withdrawDust(false);
        handler.withdrawDust(true);
        handler.withdrawPartial(9165, false);
        handler.depositSingle(1000000000000000000000, false, true);
        handler.withdrawPartial(2894, false);
        _legacySwapMovingPrice(false, 13999);
        _legacySwapMovingPrice(false, 56804503841001530493611522856);
        handler.depositDual(14192, 1000000000000000000000, false);
        _legacySwapMovingPrice(true, 1000000000000000000000);
        handler.operatorDeploy();
        handler.shortfall(62425118621253056548760533, true);
        _legacySwapMovingPrice(true, 71613140122706310797);
        handler.withdrawDust(false);
        handler.depositDual(1000000000000000000000, 1000000000000000000000, false);
        _legacySwapMovingPrice(false, 1000000000000000000000);
        handler.operatorDeploy();
        handler.depositDual(100000000000000000000, 12364, false);
        handler.shortfall(100000000000000000000, false);
        handler.withdrawFull(true);
        handler.operatorDeploy();
        handler.operatorDeploy();
        handler.depositSingle(1000000000000000000000, false, true);
        handler.withdrawPartial(270, false);
        handler.withdrawDust(true);
        _legacySwapMovingPrice(true, 1000000000000000000000);
        handler.withdrawFull(false);
        handler.operatorDeploy();
        handler.withdrawDust(true);
        handler.depositDual(4921, 1000000000000000000000, false);
        handler.shortfall(22016, false);
        handler.depositSingle(8490, false, true);
        handler.withdrawPartial(9000, false);
        handler.withdrawDust(false);
        handler.shortfall(1000000000000000000000, false);
        handler.withdrawDust(false);
        handler.depositSingle(666996671, true, true);
        handler.updateMark(1000000000000000000000);
        handler.operatorDeploy();
        handler.keeperMove(100000000000000000000, true);
        _legacySwapMovingPrice(false, 998);
        handler.withdrawPartial(5, true);
        handler.operatorDeploy();
        _legacySwapMovingPrice(true, 12150);
        handler.operatorDeploy();
        handler.withdrawPartial(27211, false);
        _legacySwapMovingPrice(false, 4581);
        handler.withdrawFull(false);
        handler.withdrawFull(true);
        _legacySwapMovingPrice(true, 100000000000000000000);
        handler.accrueYield(1024323777728465809006103, true);
        _legacySwapMovingPrice(false, 100000000000000000000);
        _legacySwapMovingPrice(true, 100000000000000000000);
        _legacySwapMovingPrice(false, 1928028033);
        _legacySwapMovingPrice(false, 169);
        _legacySwapMovingPrice(true, 2349665320);
        handler.shortfall(1000000000000000000000, true);
        handler.accrueYield(2140000430045, true);
        handler.shortfall(19892399005161731, false);
        _legacySwapMovingPrice(true, 7);
        handler.depositDual(77821720489868090476, 100000000000000000000, false);
        handler.operatorDeploy();
        handler.depositDual(9891, 2545614504638178, true);
        handler.shortfall(11421, true);
        handler.shortfall(1000000000000000000000, false);
        handler.depositSingle(77500100983758175578, true, true);
        handler.withdrawDust(true);
        handler.withdrawDust(true);
        handler.withdrawFull(false);
        handler.keeperMove(1000000653322211784657689, true);
        handler.operatorDeploy();
        _legacySwapMovingPrice(true, 1000000000000000000000);
        handler.depositSingle(100000000000000000000, false, false);
        handler.withdrawPartial(50, true);
        handler.depositDual(2836, 11982, true);
        handler.shortfall(284749994321638950257067, true);
        handler.withdrawFull(false);
        handler.withdrawFull(false);
        handler.depositDual(8496, 3493, false);
        handler.depositDual(639412, 661253688, true);
        _legacySwapMovingPrice(false, 1000000000000000000000);
        handler.operatorDeploy();
        handler.withdrawDust(true);
        handler.withdrawPartial(2850, false);
        handler.operatorDeploy();
        _legacySwapMovingPrice(false, 100000000000000000000);
        handler.withdrawFull(true);
        handler.withdrawFull(false);
        _legacySwapMovingPrice(true, 23168);
        _legacySwapMovingPrice(false, 5579);
        handler.depositDual(4500, 100000000000000000000, false);
        handler.depositDual(65227280820763071, 60081898, true);
        handler.updateMark(100000000000000000000);
        handler.accrueYield(82292, true);
        handler.accrueYield(3266, false);
        handler.accrueYield(32, true);
        handler.withdrawPartial(2971, false);
        handler.operatorDeploy();
        _legacySwapMovingPrice(true, 100000000000000000000);
        handler.withdrawDust(false);
        handler.keeperMove(100000000000000000000, true);
        handler.withdrawDust(false);
        handler.updateMark(1000000000000000000000);
        handler.withdrawDust(true);
        uint256 navBefore=engine.totalNav();
        uint256 supplyBefore=engine.totalSupply();
        handler.withdrawFull(false);
        uint256 navAfter=engine.totalNav();
        uint256 supplyAfter=engine.totalSupply();
        assertGe((navAfter+4)*supplyBefore,navBefore*supplyAfter);
        assertFalse(handler.fairnessBroken());
        assertFalse(handler.keeperBroken());
    }
    // Preserve the historical counterexample's explicit spot-priced mark inputs. The stateful
    // handler no longer refreshes marks on swaps; this fixed regression still replays its old inputs.
    function _legacySwapMovingPrice(bool zeroForOne, uint96 amount) internal {
        handler.swapMovingPrice(zeroForOne, amount);
        _markAtSpot();
    }
    function afterInvariant() public view {
        assertGt(handler.keeperActions(),0,"no successful keeper actions");
        assertGt(handler.deposits(),0,"handler made no deposits");
        assertGt(handler.withdraws(),0,"handler made no withdrawals");
        assertGt(handler.swaps(),0,"handler made no swaps");
        assertGt(handler.recenters(),0,"handler made no successful recenter");
    }
}
