// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MarketEngineFixture, MarketEngineCoreHarness} from "./MarketEngineCore.t.sol";
import {MintwareMarketLifecycleModule, IMarketLifecycleHost} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {IMarketAdapterBinding} from "../../src/vaults/IMarketAdapterBinding.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {EngineTestAdapter} from "./MarketEngineTestMocks.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Vm} from "forge-std/Vm.sol";

contract MarketLifecycleDelegateCallTest is MarketEngineFixture {
    function testFuzz_directPauseCallReverts(uint256 slot, uint256 duration, uint8 op) public {
        MintwareMarketLifecycleModule module = engine.lifecycleModule();
        bytes32 beforeValue = vm.load(address(module), bytes32(slot));
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.configurePauseDuration(slot, duration, op);
        assertEq(vm.load(address(module), bytes32(slot)), beforeValue);
    }

    function test_allOtherStateChangingEntriesRejectDirectCalls() public {
        MintwareMarketLifecycleModule module = engine.lifecycleModule();
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.adapterMove(IMarketAdapterBinding(address(adapter0)), IERC20(address(token0)), 1, true);
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.keeperConfigure(0, uint256(uint160(alice)), 0);
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.keeperAllocateIdle(1, 1, bytes32(0), bytes32(0));
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.keeperDeployLiquidity(1, 1, false, 0, 0, 0, 1, bytes32(0), bytes32(0));
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.executeCallback(IPoolManager(address(pm)), key, -600, 600,
            IERC20(address(token0)), IERC20(address(token1)), 0, "", 0);
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.configureAdapters(address(adapter0), address(adapter1));
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.activate();
    }

    function testFuzz_directRecenterRejectsCallerChosenSlots(uint256 unlockSlot, uint256 recenterSlot) public {
        MintwareMarketLifecycleModule module = engine.lifecycleModule();
        bytes32 beforeUnlock = vm.load(address(module), bytes32(unlockSlot));
        bytes32 beforeRecenter = vm.load(address(module), bytes32(recenterSlot));
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        module.recenter(1, unlockSlot, recenterSlot);
        assertEq(vm.load(address(module), bytes32(unlockSlot)), beforeUnlock);
        assertEq(vm.load(address(module), bytes32(recenterSlot)), beforeRecenter);
        vm.expectRevert(MintwareMarketEngineCore.InvalidConfiguration.selector);
        MintwareMarketLifecycleModule(address(engine)).recenter(1, unlockSlot, recenterSlot);
    }

    function test_selfCallBridgesRejectExternalCallers() public {
        vm.expectRevert(MintwareMarketEngineCore.InvalidConfiguration.selector);
        IMarketLifecycleHost(address(engine)).lifecycleCheckSpot();
        vm.expectRevert(MintwareMarketEngineCore.InvalidConfiguration.selector);
        IMarketLifecycleHost(address(engine)).lifecycleCollectFees();
    }

    function _freshEngine() private returns (MarketEngineCoreHarness fresh, EngineTestAdapter a0, EngineTestAdapter a1) {
        MintwareMarketLifecycleModule module = engine.lifecycleModule();
        fresh = new MarketEngineCoreHarness(_config(address(module)), address(module).codehash);
        a0 = new EngineTestAdapter(token0);
        a1 = new EngineTestAdapter(token1);
        a0.bind(address(fresh));
        a1.bind(address(fresh));
    }

    function testFuzz_setupRemainsOwnerOnly(address caller) public {
        vm.assume(caller != address(this));
        (MarketEngineCoreHarness fresh, EngineTestAdapter a0, EngineTestAdapter a1) = _freshEngine();
        vm.startPrank(caller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, caller));
        fresh.configureAdapters(address(a0), address(a1));
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, caller));
        fresh.activate();
        vm.stopPrank();
        assertEq(address(fresh.adapter0()), address(0));
        assertFalse(fresh.activated());
    }

    function test_setupValidationOneShotAndActivationEvent() public {
        (MarketEngineCoreHarness fresh, EngineTestAdapter a0, EngineTestAdapter a1) = _freshEngine();
        vm.expectRevert(MintwareMarketEngineCore.NotActivated.selector);
        fresh.recenter(1);
        vm.expectRevert(MintwareMarketEngineCore.InvalidAdapter.selector);
        fresh.activate();
        vm.expectRevert(MintwareMarketEngineCore.InvalidAdapter.selector);
        fresh.configureAdapters(address(a1), address(a0));
        vm.expectRevert(MintwareMarketEngineCore.InvalidAdapter.selector);
        fresh.configureAdapters(address(adapter0), address(adapter1)); // different engine binding
        fresh.pause(); // setup has never been pause-gated
        fresh.configureAdapters(address(a0), address(a1));
        vm.expectRevert(MintwareMarketEngineCore.AlreadyActivated.selector);
        fresh.configureAdapters(address(a0), address(a1));
        vm.recordLogs();
        fresh.activate();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, address(fresh));
        assertEq(logs[0].topics[0], keccak256("EngineActivated(address,address,address)"));
        assertEq(logs[0].topics[1], bytes32(uint256(uint160(address(a0)))));
        assertEq(logs[0].topics[2], bytes32(uint256(uint160(address(a1)))));
        assertEq(logs[0].topics[3], bytes32(uint256(uint160(address(mark)))));
        assertTrue(fresh.activated());
        assertTrue(fresh.paused());
        vm.expectRevert(MintwareMarketEngineCore.AlreadyActivated.selector);
        fresh.activate();
    }

    function test_activationPreservesAdapterNavError() public {
        (MarketEngineCoreHarness fresh, EngineTestAdapter a0, EngineTestAdapter a1) = _freshEngine();
        fresh.configureAdapters(address(a0), address(a1));
        vm.mockCallRevert(address(a1), abi.encodeCall(EngineTestAdapter.totalAssets, ()), hex"12345678");
        vm.expectRevert(abi.encodeWithSelector(MintwareMarketEngineCore.AdapterNavUnavailable.selector, address(a1)));
        fresh.activate();
        assertFalse(fresh.activated());
    }

    function testFuzz_recenterPermissionlessCooldownAndPause(uint16 elapsedRaw) public {
        _deposit(alice, 100e18, 100e18);
        _deployBand();
        _moveToTick(-480);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _markAtSpot();
        vm.prank(bob);
        engine.recenter(1);
        uint256 at = engine.lastRecenterAt();
        assertEq(at, vm.getBlockTimestamp());
        uint256 supply = engine.totalSupply();
        _moveToTick(engine.tickLower() + engine.recenterEdgeTicks());
        _markAtSpot();
        vm.warp(at + bound(elapsedRaw, 0, 1 hours - 1));
        vm.prank(bob);
        vm.expectRevert(MintwareMarketEngineCore.RecenterNotDue.selector);
        engine.recenter(1);
        vm.warp(at + 1 hours);
        engine.pause();
        vm.prank(bob);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        engine.recenter(1);
        engine.unpause();
        int24 oldLower = engine.tickLower();
        int24 oldUpper = engine.tickUpper();
        vm.recordLogs();
        vm.prank(bob);
        engine.recenter(1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        Vm.Log memory last = logs[logs.length - 1];
        assertEq(last.emitter, address(engine));
        assertEq(last.topics[0], keccak256("PositionRecentered(int24,int24,int24,int24,uint128)"));
        assertEq(last.data, abi.encode(oldLower, oldUpper, engine.tickLower(), engine.tickUpper(), engine.positionLiquidity()));
        assertEq(engine.lastRecenterAt(), at + 1 hours);
        assertEq(engine.totalSupply(), supply);
        assertEq(engine.balanceOf(alice), supply);
    }

    function testFuzz_recenterFailedMinimumRollsBack(uint96 raw) public {
        _deposit(alice, bound(raw, 1e18, 10_000e18), 100e18);
        _deployBand();
        _moveToTick(-480);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _markAtSpot();
        uint128 liquidity = engine.positionLiquidity();
        uint256 nav = engine.totalNav();
        uint256 supply = engine.totalSupply();
        int24 lower = engine.tickLower();
        int24 upper = engine.tickUpper();
        vm.prank(bob);
        vm.expectRevert(MintwareMarketEngineCore.InsufficientLiquidity.selector);
        engine.recenter(type(uint128).max);
        assertEq(engine.positionLiquidity(), liquidity);
        assertEq(engine.tickLower(), lower);
        assertEq(engine.tickUpper(), upper);
        assertEq(engine.lastRecenterAt(), 0);
        assertEq(engine.totalNav(), nav);
        assertEq(engine.totalSupply(), supply);
        // The failed delegatecall must not leave the unlock hash set.
        vm.prank(bob);
        engine.recenter(1);
    }

    function test_creationHexPreservesPinAndDirectCallGuard() public {
        bytes memory text = bytes(vm.readFile(
            "contracts-v4/script/data/MintwareMarketLifecycleModuleV2.creation.hex"
        ));
        uint256 length = text.length;
        while (length > 2 && (text[length - 1] == 0x0a || text[length - 1] == 0x0d)) --length;
        assembly ("memory-safe") { mstore(text, length) }
        bytes memory creation = vm.parseBytes(string(text));
        address deployed;
        assembly ("memory-safe") { deployed := create(0, add(creation, 32), mload(creation)) }
        assertTrue(deployed != address(0));
        assertEq(deployed.codehash, address(engine.lifecycleModule()).codehash);
        vm.expectRevert(MintwareMarketLifecycleModule.DelegateCallOnly.selector);
        MintwareMarketLifecycleModule(deployed).configurePauseDuration(0, 0, 0);
    }

    function _assertInstantLogs(uint256 duration, bool cancelled) private {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, cancelled ? 2 : 1);
        if (cancelled) {
            assertEq(logs[0].emitter, address(engine));
            assertEq(logs[0].topics[0], keccak256("MaxPauseDurationCancelled()"));
        }
        Vm.Log memory applied = logs[logs.length - 1];
        assertEq(applied.emitter, address(engine));
        assertEq(applied.topics[0], keccak256("MaxPauseDurationSet(uint256)"));
        assertEq(abi.decode(applied.data, (uint256)), duration);
    }

    function testFuzz_instantDelegateCallEvents(uint32 raw, bool pending, bool disableProposal) public {
        uint256 duration = bound(raw, 1, 30 days);
        if (pending) engine.setMaxPauseDuration(disableProposal ? 0 : 60 days);
        vm.recordLogs();
        engine.setMaxPauseDuration(duration);
        _assertInstantLogs(duration, pending);
        assertEq(engine.maxPauseDuration(), duration);
        (uint256 value, uint256 eta) = engine.pendingMaxPauseDuration();
        assertEq(value, 0);
        assertEq(eta, 0);
        // Reapplying an unchanged value must not report a nonexistent cancellation.
        vm.recordLogs();
        engine.setMaxPauseDuration(duration);
        _assertInstantLogs(duration, false);
        assertEq(engine.lifecycleModule().keeper(), address(0)); // direct view remains callable
    }

    function test_unchangedValueDiscardsProposal_andReenableHasNoSpuriousCancellation() public {
        engine.setMaxPauseDuration(0);
        vm.recordLogs();
        engine.setMaxPauseDuration(30 days);
        _assertInstantLogs(30 days, true);
        engine.setMaxPauseDuration(0);
        vm.warp(block.timestamp + 48 hours);
        engine.applyMaxPauseDuration();
        vm.recordLogs();
        engine.setMaxPauseDuration(1 days);
        _assertInstantLogs(1 days, false);
    }
}
