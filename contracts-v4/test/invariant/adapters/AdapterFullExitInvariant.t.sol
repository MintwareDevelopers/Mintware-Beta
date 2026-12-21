// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IYieldAdapter} from "../../../src/vaults/IYieldAdapter.sol";
import {MintwareERC4626YieldAdapter} from "../../../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MintwareIdleYieldAdapter} from "../../../src/vaults/MintwareIdleYieldAdapter.sol";
import {MockERC20} from "../../mocks/MockERC20.sol";
import {MockFeeERC4626} from "../../mocks/MockFeeERC4626.sol";
import {MockERC4626} from "../../mocks/MockERC4626.sol";

contract AdapterFullExitHandler is Test {
    MockERC20 public token;
    IYieldAdapter public adapter;
    address public source;
    bool public idle;
    uint256 public supplied;
    uint256 public donated;
    uint256 public delivered;
    uint256 public deposits;
    uint256 public withdrawals;
    uint256 public probes;
    uint256 public cappedProbes;

    constructor(uint8 mode) {
        token = new MockERC20("Quote", "Q", 6);
        idle = mode == 0;
        if (idle) {
            adapter = new MintwareIdleYieldAdapter(address(token), address(this), address(this), type(uint256).max);
        } else {
            source = mode == 1 ? address(new MockERC4626(IERC20(address(token))))
                : address(new MockFeeERC4626(IERC20(address(token)), 10));
            adapter = new MintwareERC4626YieldAdapter(address(token), source, address(this), address(this));
        }
        token.approve(address(adapter), type(uint256).max);
    }

    function supply(uint256 seed) public {
        uint256 amount = bound(seed, 1e6, 5e6);
        if (idle) MintwareIdleYieldAdapter(address(adapter)).setDepositCap(type(uint256).max);
        token.mint(address(this), amount); adapter.deposit(amount);
        supplied += amount; deposits++;
    }
    function donate(uint256 seed) public {
        uint256 amount = bound(seed, 0, 1e6);
        token.mint(idle ? address(adapter) : source, amount); donated += amount;
    }
    function withdraw(uint256 seed) public {
        uint256 before = token.balanceOf(address(this));
        uint256 got = adapter.withdraw(bound(seed, 0, 10e6));
        assertEq(token.balanceOf(address(this)) - before, got);
        delivered += got; withdrawals++;
    }
    function nextBlock(uint256 seed) public { vm.roll(vm.getBlockNumber() + bound(seed, 1, 10)); }
    function caps(bool enabled) public {
        if (idle) {
            MintwareIdleYieldAdapter(address(adapter)).setDepositCap(enabled ? 0 : type(uint256).max);
        } else {
            MintwareERC4626YieldAdapter a = MintwareERC4626YieldAdapter(address(adapter));
            a.setPerBlockWithdrawCap(enabled ? 10e6 : 0);
            if (a.perBlockWithdrawCapEta() != 0) {
                vm.warp(a.perBlockWithdrawCapEta()); a.applyPerBlockWithdrawCap();
            }
        }
    }

    /// Execute the exit to test the promise; comparing preview views to themselves is not an oracle.
    /// Snapshot isolation means this probe does not erase the stateful action history.
    function probeFullExit() public {
        uint256 snap = vm.snapshotState();
        uint256 reported = adapter.totalAssets();
        uint256 available = adapter.maxWithdrawable();
        uint256 before = token.balanceOf(address(this));
        uint256 got = adapter.withdraw(type(uint256).max);
        assertEq(got, token.balanceOf(address(this)) - before);
        assertGe(got, available, "maxWithdrawable overstates delivered full request");
        vm.revertToState(snap);
        snap = vm.snapshotState();
        caps(false);
        before = token.balanceOf(address(this));
        adapter.withdraw(type(uint256).max);
        assertGe(token.balanceOf(address(this)) - before, reported, "NAV overstates full redemption");
        assertEq(adapter.totalAssets(), 0, "full request leaves realizable assets");
        vm.revertToState(snap);
        probes++;
    }

    function probeCappedExit() public {
        uint256 snap = vm.snapshotState();
        caps(true);
        uint256 reported = adapter.totalAssets();
        uint256 before = token.balanceOf(address(this));
        // Scale with the actual claim so the deep campaign has the same exit property.
        uint256 blocks = reported / 10e6 + 2;
        for (uint256 i; adapter.totalAssets() != 0 && i < blocks; ++i) {
            vm.roll(vm.getBlockNumber() + 1);
            uint256 available = adapter.maxWithdrawable();
            uint256 got = adapter.withdraw(type(uint256).max);
            assertGe(got, available, "fresh block promise not delivered");
            assertGt(got, 0, "cap strands an exit across blocks");
        }
        assertEq(adapter.totalAssets(), 0, "capped full exit leaves assets");
        assertGe(token.balanceOf(address(this)) - before, reported, "capped full exit understates NAV");
        vm.revertToState(snap);
        cappedProbes++;
    }

    function check() external view {
        assertLe(delivered + adapter.totalAssets(), supplied + donated, "claims exceed funding and yield");
        assertLe(adapter.maxWithdrawable(), adapter.totalAssets());
    }
}

abstract contract AdapterFullExitInvariantBase is StdInvariant, Test {
    AdapterFullExitHandler internal handler;
    function mode() internal pure virtual returns (uint8);
    function setUp() public {
        handler = new AdapterFullExitHandler(mode());
        handler.supply(5e6); handler.donate(1e6); handler.caps(true);
        handler.withdraw(1e6); handler.probeFullExit(); handler.probeCappedExit();
        bytes4[] memory sels = new bytes4[](7);
        sels[0] = handler.supply.selector; sels[1] = handler.donate.selector; sels[2] = handler.withdraw.selector;
        sels[3] = handler.nextBlock.selector; sels[4] = handler.caps.selector;
        sels[5] = handler.probeFullExit.selector; sels[6] = handler.probeCappedExit.selector;
        targetContract(address(handler)); targetSelector(FuzzSelector(address(handler), sels));
    }
    function invariant_realized_full_exit_backs_reported_assets() public view virtual { handler.check(); }
    function afterInvariant() public {
        handler.probeFullExit(); handler.probeCappedExit();
        assertGt(handler.deposits(), 0); assertGt(handler.withdrawals(), 0);
        assertGt(handler.probes(), 0); assertGt(handler.cappedProbes(), 0);
    }
    function testFuzz_full_exit_with_yield_and_caps(uint256 depositSeed, uint256 yieldSeed, uint256 withdrawalSeed) public {
        handler.supply(depositSeed); handler.donate(yieldSeed); handler.withdraw(withdrawalSeed);
        handler.probeFullExit(); handler.probeCappedExit(); handler.check();
    }
}
contract IdleFullExitInvariantTest is AdapterFullExitInvariantBase {
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_realized_full_exit_backs_reported_assets() public view override { super.invariant_realized_full_exit_backs_reported_assets(); }
    function mode() internal pure override returns (uint8) { return 0; }
}
contract ERC4626FullExitInvariantTest is AdapterFullExitInvariantBase {
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_realized_full_exit_backs_reported_assets() public view override { super.invariant_realized_full_exit_backs_reported_assets(); }
    function mode() internal pure override returns (uint8) { return 1; }
}
contract ERC4626FeeFullExitInvariantTest is AdapterFullExitInvariantBase {
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: deep.invariant.fail-on-revert = true
    function invariant_realized_full_exit_backs_reported_assets() public view override { super.invariant_realized_full_exit_backs_reported_assets(); }
    function mode() internal pure override returns (uint8) { return 2; }
}
