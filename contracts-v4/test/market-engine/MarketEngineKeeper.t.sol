// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MarketEngineFixture} from "./MarketEngineCore.t.sol";
import {MintwareMarketLifecycleModule as Module} from "../../src/vaults/MintwareMarketLifecycleModule.sol";

contract MarketEngineKeeperTest is MarketEngineFixture {
    Module k;
    address bot = address(0xB07);
    bytes32 constant REASON = keccak256("idle_excess");
    bytes32 constant HASH = keccak256("canonical decision");
    event KeeperAction(uint8 indexed action,uint256 amount0,uint256 amount1,uint256 valueQuote,bytes32 reasonCode,bytes32 decisionHash);

    function _configure(uint8 param, uint256 value, uint8 op) internal {
        if (param == 0) Module(address(engine)).keeperConfigure(param, value, op);
        else marketPolicy.configure(address(engine), param + 1, value, op);
    }

    function setUp() public override {
        super.setUp();
        k = Module(address(engine));
        _configure(0, uint160(bot), 0);
        _configure(1, 100e18, 0);
        _configure(2, 200e18, 0);
        _configure(3, 60, 0);
        _configure(4, 100, 0);
        _configure(5, 2000, 0);
        vm.warp(block.timestamp + 48 hours);
        for (uint8 i; i < 5; ++i) if (i != 3) _configure(i, 0, 1);
        mark.set(1e18,uint64(block.timestamp));
        _deposit(alice,500e18,500e18);
    }
    function allocate(uint256 a) internal {
        engine.recallIdle(a,0);
        vm.prank(bot); k.keeperAllocateIdle(a,0,REASON,HASH);
    }
    function test_actionBoundary_event_andReserve() public {
        engine.recallIdle(100e18,0);
        vm.expectEmit(true,false,false,true,address(engine));
        emit KeeperAction(0,100e18,0,100e18,REASON,HASH);
        vm.prank(bot); k.keeperAllocateIdle(100e18,0,REASON,HASH);
        vm.warp(block.timestamp+60);
        engine.recallIdle(100e18+1,0);
        vm.expectRevert(Module.KeeperLimit.selector); vm.prank(bot);
        k.keeperAllocateIdle(100e18+1,0,REASON,HASH);
    }
    function test_exactRollingWindow_cooldownBoundary() public {
        uint256 start=vm.getBlockTimestamp();
        allocate(100e18);
        vm.warp(start+59);
        vm.expectRevert(Module.KeeperLimit.selector); vm.prank(bot);
        k.keeperAllocateIdle(1,0,REASON,HASH);
        vm.warp(start+60); allocate(100e18);
        vm.warp(start+1 days-1); mark.set(1e18,uint64(block.timestamp));
        vm.expectRevert(Module.KeeperLimit.selector); vm.prank(bot);
        k.keeperAllocateIdle(1,0,REASON,HASH);
        vm.warp(start+1 days); allocate(100e18);
        (,,,,uint256 total)=k.keeperState(); assertEq(total,200e18);
    }
    function test_timelock_tightening_cancels_pending_removalInstant() public {
        _configure(1,101e18,0);
        vm.expectRevert(bytes4(keccak256("PolicyTimelock()"))); _configure(1,0,1);
        _configure(1,99e18,0);
        vm.expectRevert(bytes4(keccak256("PolicyTimelock()"))); _configure(1,0,1);
        _configure(3,120,0); // larger cooldown is immediate
        _configure(3,60,0);
        vm.expectRevert(bytes4(keccak256("PolicyTimelock()"))); _configure(3,0,1);
        _configure(5,3000,0);
        _configure(5,2000,0);
        vm.expectRevert(bytes4(keccak256("PolicyTimelock()"))); _configure(5,0,1);
        _configure(0,uint160(bob),0);
        _configure(0,0,0); assertEq(k.keeper(),address(0));
        vm.warp(block.timestamp+48 hours);
        vm.expectRevert(Module.KeeperTimelock.selector); _configure(0,0,1);
        vm.expectRevert(Module.KeeperUnauthorized.selector); vm.prank(bot);
        k.keeperAllocateIdle(1,0,REASON,HASH);
    }
    function test_configurationHardCeilings_andCancellation() public {
        uint256[6] memory bad=[uint256(type(uint160).max)+1,1e36+1,1e36+1,59,1001,10001];
        for(uint8 i;i<6;++i){vm.expectRevert(i == 0 ? Module.KeeperLimit.selector : bytes4(keccak256("InvalidSetting()")));_configure(i,bad[i],0);}
        vm.expectRevert(bytes4(keccak256("InvalidSetting()"))); _configure(3,86401,0);
        _configure(1,1e36,0); _configure(1,0,2);
        vm.warp(block.timestamp+48 hours);
        vm.expectRevert(bytes4(keccak256("PolicyTimelock()"))); _configure(1,0,1);
    }
    function test_nonKeeper_and_ownerFunctions_refused() public {
        vm.expectRevert(Module.KeeperUnauthorized.selector); k.keeperAllocateIdle(1,0,REASON,HASH);
        vm.startPrank(bot);
        vm.expectRevert(); engine.allocateIdle(1,0);
        vm.expectRevert(); engine.deployLiquidity(0,0,false,0,0,0,1);
        vm.expectRevert(); engine.configureAdapters(address(adapter0),address(adapter1));
        vm.expectRevert(); engine.activate();
        vm.expectRevert(); engine.pause();
        vm.expectRevert(); engine.unpause();
        vm.expectRevert(); engine.setGuardian(bot);
        vm.expectRevert(); engine.transferOwnership(bot);
        vm.expectRevert(); engine.withdraw(1,alice,0,0);
        vm.expectRevert(); _configure(1,1e36,0);
        vm.stopPrank();
        // An arbitrary module callback must never be routable through the fallback.
        (bool ok,)=address(engine).call(abi.encodeWithSelector(Module.executeCallback.selector));
        assertFalse(ok);
    }
    function test_deploy_existingCashCounts_andReserveRollback() public {
        engine.recallIdle(51e18,50e18);
        vm.expectRevert(Module.KeeperLimit.selector); vm.prank(bot);
        k.keeperDeployLiquidity(0,0,false,0,0,0,1,REASON,HASH);
        engine.allocateIdle(1e18,0);
        uint256 before=engine.totalNav();
        vm.prank(bot); k.keeperDeployLiquidity(0,0,false,0,0,0,1,REASON,HASH);
        assertGt(engine.positionLiquidity(),0); assertApproxEqAbs(engine.totalNav(),before,2);
        _configure(5,10000,0);
        vm.warp(block.timestamp+60);
        uint128 lp=engine.positionLiquidity();
        (,,,,uint256 spent)=k.keeperState();
        vm.expectRevert(Module.KeeperLimit.selector); vm.prank(bot);
        k.keeperDeployLiquidity(1e18,1e18,false,0,0,0,1,REASON,HASH);
        assertEq(engine.positionLiquidity(),lp);
        (,,,,uint256 afterSpent)=k.keeperState(); assertEq(spent,afterSpent);
    }
    function test_reserveBoundary_allocation_illiquidAdapter() public {
        _configure(5,10000,0);
        allocate(1e18); // exactly 100% serviceable
        vm.warp(block.timestamp+60);
        engine.recallIdle(1,0);
        adapter0.setWithdrawableCap(adapter0.totalAssets()-1);
        vm.expectRevert(Module.KeeperLimit.selector); vm.prank(bot);
        k.keeperAllocateIdle(1,0,REASON,HASH);
    }
    function test_slippageBoundary_bothDirections() public {
        for(uint256 i;i<2;++i) {
            bool side=i==0;
            uint256 snap=vm.snapshotState();
            // 1 token swap at mark 1, maximum slippage 1%.
            vm.expectRevert(Module.KeeperLimit.selector); vm.prank(bot);
            k.keeperDeployLiquidity(20e18,20e18,side,1e18,0.99e18-1,
                side?SQRT-1e24:SQRT+1e24,1,REASON,HASH);
            vm.prank(bot);
            k.keeperDeployLiquidity(20e18,20e18,side,1e18,0.99e18,
                side?SQRT-1e24:SQRT+1e24,1,REASON,HASH);
            assertTrue(vm.revertToState(snap));
        }
    }
    function test_unavailablePolicy_onlyBlocksKeeper_notExitsOrHarvest() public {
        _deployBand();
        vm.etch(address(marketPolicy), hex"60006000fd");
        vm.expectRevert(); vm.prank(bot);
        k.keeperAllocateIdle(1,0,REASON,HASH);
        vm.prank(bob); engine.harvest();
        engine.recallIdle(1,1); // owner-only since self-audit ENGINE-02; still independent of keeper policy
        uint256 shares = engine.balanceOf(alice)/10;
        vm.prank(alice); (uint256 burned,,) = engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);
    }
    function test_keeperLogicNeverBlocksExitHarvestRecallRecenter() public {
        _deployBand();
        _configure(1,0,0); _configure(2,0,0); _configure(5,10000,0);
        _configure(0,0,0);
        vm.prank(bob); engine.harvest();
        engine.recallIdle(1,1); // owner-only since self-audit ENGINE-02; still independent of keeper policy
        uint256 shares=engine.balanceOf(alice)/10;
        vm.prank(alice); engine.withdraw(shares,alice,0,0);
        _moveToTick(-500); _markAtSpot();
        vm.warp(block.timestamp+1 hours); _markAtSpot();
        vm.prank(bob); engine.recenter(1);
    }
}
