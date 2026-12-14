// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {MarketEngineFixture,MarketEngineCoreHarness} from "./MarketEngineCore.t.sol";
import {EngineTestToken,EngineTestAdapter} from "./MarketEngineTestMocks.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";

contract ReserveHandler is Test {
    MarketEngineCoreHarness immutable engine;
    EngineTestToken immutable token;
    EngineTestAdapter immutable adapter;
    address immutable user;
    address immutable reserve;
    uint256 public inflows;
    uint256 public exits;
    bool public capBroken;
    bool public exitBlocked;
    constructor(MarketEngineCoreHarness e,EngineTestToken t,EngineTestAdapter a,address u,address r) {
        engine=e; token=t; adapter=a; user=u; reserve=r;
    }
    function deposit(uint96 raw,bool isReserve) public {
        uint256 amount = bound(raw,1e18,100e18);
        address who = isReserve ? reserve : user;
        token.mint(who,amount);
        vm.prank(who);
        try engine.deposit(amount,0,1) { if(isReserve) _check(); } catch {}
    }
    function transferToReserve(uint96 raw) public {
        uint256 balance = engine.balanceOf(user);
        if(balance==0) return;
        vm.prank(user);
        try engine.transfer(reserve,bound(raw,1,balance)) { _check(); } catch {}
    }
    function yieldAccrue(uint96 raw) public { adapter.accrue(bound(raw,0,10e18)); }
    function exit(uint16 raw,bool isReserve,bool failedPolicy) public {
        address who = isReserve ? reserve : user;
        uint256 balance = engine.balanceOf(who);
        if(balance < 1e12) return;
        uint256 shares = balance * bound(raw,1,10000) / 10000;
        address policy = address(engine.policy());
        bytes memory code = policy.code;
        if(failedPolicy) vm.etch(policy,hex"60006000fd");
        vm.prank(who);
        try engine.withdraw(shares,who,0,0) returns(uint256 burned,uint256,uint256) {
            exits++;
            if(burned != shares) exitBlocked=true;
        } catch { exitBlocked=true; }
        if(failedPolicy) vm.etch(policy,code);
    }
    function _check() private {
        inflows++;
        uint256 r=engine.balanceOf(reserve);
        uint256 s=engine.totalSupply();
        // Independent cross-multiplied oracle, recorded immediately after inflow. Later user exits
        // or yield can legitimately put the reserve over a limit without forcing liquidation.
        if(r*10000 > (s-r)*5000 || r*engine.totalNav() > 1000e18*s) capBroken=true;
    }
}

contract MarketEngineReserveInvariantTest is StdInvariant,MarketEngineFixture {
    ReserveHandler handler;
    function setUp() public override {
        super.setUp();
        marketPolicy.configure(address(engine),7,uint160(bob),0);
        marketPolicy.configure(address(engine),8,5000,0);
        marketPolicy.configure(address(engine),9,1000e18,0);
        vm.warp(block.timestamp+48 hours);
        for(uint8 i=7;i<10;++i) marketPolicy.configure(address(engine),i,0,1);
        mark.set(1e18,uint64(block.timestamp));
        handler=new ReserveHandler(engine,token0,adapter0,alice,bob);
        handler.deposit(100e18,false); handler.deposit(10e18,true);
        handler.exit(1000,false,true); // non-vacuous failed-policy exit on every run
        targetContract(address(handler));
        bytes4[] memory selectors=new bytes4[](4);
        selectors[0]=handler.deposit.selector; selectors[1]=handler.transferToReserve.selector;
        selectors[2]=handler.yieldAccrue.selector; selectors[3]=handler.exit.selector;
        targetSelector(FuzzSelector(address(handler),selectors));
    }
    function invariant_reserve_caps_at_every_successful_inflow() public view { assertFalse(handler.capBroken()); }
    function invariant_exits_ignore_reserve_terms() public view { assertFalse(handler.exitBlocked()); }
    function afterInvariant() public view { assertGt(handler.inflows(),0); assertGt(handler.exits(),0); }
}
