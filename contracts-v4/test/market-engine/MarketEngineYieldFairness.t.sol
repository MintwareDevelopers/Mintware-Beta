// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {MarketEngineFixture, MarketEngineCoreHarness} from "./MarketEngineCore.t.sol";
import {EngineTestToken, EngineTestAdapter} from "./MarketEngineTestMocks.sol";

contract YieldFairnessHandler is Test {
    MarketEngineCoreHarness immutable engine;
    EngineTestToken immutable token;
    EngineTestAdapter immutable adapter;
    address immutable small;
    address immutable large;
    bool public overcharged;
    uint256 public exits;
    uint256 public yieldAccrued;
    constructor(MarketEngineCoreHarness e, EngineTestToken t, EngineTestAdapter a, address s, address l) {
        engine=e; token=t; adapter=a; small=s; large=l;
    }
    function accrue(uint96 raw) external {
        uint256 gain=bound(raw,0,10e18);
        adapter.accrue(gain); yieldAccrued+=gain;
    }
    function harvest() external { engine.harvest(); }
    function exit(bool smallFirst, uint16 raw) public {
        address who = smallFirst ? small : large;
        uint256 balance = engine.balanceOf(who);
        if (balance < 1e12) return;
        uint256 shares = balance * bound(raw, 1, 10000) / 10000;
        uint256 supply = engine.totalSupply();
        uint256 gross = engine.totalNav();
        uint256 feeBefore = engine.feesOwed0();
        uint256 wallet = token.balanceOf(who);
        vm.prank(who);
        (uint256 burned,uint256 paid,) = engine.withdraw(shares, who, 0, 0);
        uint256 fee = engine.feesOwed0() - feeBefore;
        // Independent per-holder oracle: all newly crystallized yield fees are shared
        // across the pre-exit supply, never taken entirely from the exiting holder.
        uint256 netEntitlement = (gross-fee)*shares/supply;
        if (burned != shares || paid+1 < netEntitlement || paid > netEntitlement+1
            || token.balanceOf(who)-wallet != paid) overcharged=true;
        exits++;
    }
}

contract MarketEngineYieldFairnessInvariantTest is StdInvariant, MarketEngineFixture {
    YieldFairnessHandler handler;
    function setUp() public override {
        super.setUp();
        marketPolicy.configure(address(engine),0,1000,0);
        marketPolicy.configure(address(engine),1,uint160(address(0xFEE)),0);
        vm.warp(block.timestamp+48 hours);
        marketPolicy.configure(address(engine),0,0,1); marketPolicy.configure(address(engine),1,0,1);
        mark.set(1e18,uint64(block.timestamp));
        _deposit(alice,1e18,0); _deposit(bob,999e18,0);
        handler = new YieldFairnessHandler(engine,token0,adapter0,alice,bob);
        handler.accrue(10e18);
        handler.exit(true,1000); // Non-vacuous small-holder exit crystallizes yield.
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0]=handler.accrue.selector; selectors[1]=handler.harvest.selector; selectors[2]=handler.exit.selector;
        targetSelector(FuzzSelector(address(handler),selectors));
    }
    function invariant_no_holder_exit_charged_principal_or_another_holders_yield() public view {
        assertFalse(handler.overcharged());
        assertLe(engine.feesOwed0(),handler.yieldAccrued()/10);
        assertEq(engine.feesOwed1(),0);
    }
    function afterInvariant() public view { assertGt(handler.exits(),0); }
}

contract MarketEngineYieldExitOrderTest is MarketEngineFixture {
    function testFuzz_small_large_exit_either_order_around_accrual(bool smallFirst, bool harvestFirst, uint96 rawGain) public {
        marketPolicy.configure(address(engine),0,1000,0);
        marketPolicy.configure(address(engine),1,uint160(address(0xFEE)),0);
        vm.warp(block.timestamp+48 hours);
        marketPolicy.configure(address(engine),0,0,1); marketPolicy.configure(address(engine),1,0,1);
        mark.set(1e18,uint64(block.timestamp));
        uint256 smallShares=_deposit(alice,1e18,0);
        uint256 largeShares=_deposit(bob,999e18,0);
        uint256 gain=bound(rawGain,1,100e18);
        adapter0.accrue(gain);
        if(harvestFirst) engine.harvest();
        uint256 net=1000e18+gain-gain/10;
        address first=smallFirst?alice:bob;
        uint256 shares=smallFirst?smallShares:largeShares;
        vm.prank(first); (uint256 burned,uint256 paid,)=engine.withdraw(shares,first,0,0);
        assertEq(burned,shares);
        assertApproxEqAbs(paid,net*shares/1000e18,1);
        address second=smallFirst?bob:alice;
        shares=smallFirst?largeShares:smallShares;
        vm.prank(second); (burned,paid,)=engine.withdraw(shares,second,0,0);
        assertEq(burned,shares);
        assertApproxEqAbs(paid,net*shares/1000e18,1);
        assertEq(engine.feesOwed0(),gain/10);
    }
}
