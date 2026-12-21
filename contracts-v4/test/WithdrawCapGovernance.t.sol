// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MintwareERC4626YieldAdapter} from "../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockERC4626} from "./mocks/MockERC4626.sol";

contract WithdrawCapGovernanceTest is Test {
    MockERC20 token;
    MintwareERC4626YieldAdapter adapter;
    function setUp() public {
        token = new MockERC20("USD", "USD", 6);
        MockERC4626 source = new MockERC4626(IERC20(address(token)));
        adapter = new MintwareERC4626YieldAdapter(address(token), address(source), address(this), address(this));
        token.approve(address(adapter), type(uint256).max);
    }
    function _apply(uint256 cap) internal {
        adapter.setPerBlockWithdrawCap(cap);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        adapter.applyPerBlockWithdrawCap();
    }
    function test_delayBoundary_cancel_instantRaiseAndUnlimited_clearPending() public {
        adapter.setPerBlockWithdrawCap(100);
        assertEq(adapter.perBlockWithdrawCap(), 0);
        uint256 eta = adapter.perBlockWithdrawCapEta();
        vm.warp(eta - 1);
        vm.expectRevert(MintwareERC4626YieldAdapter.WithdrawCapNotReady.selector); adapter.applyPerBlockWithdrawCap();
        vm.warp(eta); adapter.applyPerBlockWithdrawCap();
        assertEq(adapter.perBlockWithdrawCap(), 100);
        vm.expectRevert(MintwareERC4626YieldAdapter.WithdrawCapNotReady.selector); adapter.applyPerBlockWithdrawCap();
        adapter.setPerBlockWithdrawCap(1);
        adapter.cancelPerBlockWithdrawCap();
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        vm.expectRevert(MintwareERC4626YieldAdapter.WithdrawCapNotReady.selector); adapter.applyPerBlockWithdrawCap();
        adapter.setPerBlockWithdrawCap(1);
        adapter.setPerBlockWithdrawCap(200);
        assertEq(adapter.perBlockWithdrawCap(), 200);
        assertEq(adapter.perBlockWithdrawCapEta(), 0);
        adapter.setPerBlockWithdrawCap(1);
        adapter.setPerBlockWithdrawCap(0);
        assertEq(adapter.perBlockWithdrawCap(), 0);
        assertEq(adapter.perBlockWithdrawCapEta(), 0);
    }
    function test_replacementResetsDelay_andAccessControl() public {
        adapter.setPerBlockWithdrawCap(100);
        vm.warp(vm.getBlockTimestamp() + 47 hours);
        adapter.setPerBlockWithdrawCap(1);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.expectRevert(MintwareERC4626YieldAdapter.WithdrawCapNotReady.selector); adapter.applyPerBlockWithdrawCap();
        vm.startPrank(address(0xBAD));
        vm.expectRevert(); adapter.setPerBlockWithdrawCap(0);
        vm.expectRevert(); adapter.applyPerBlockWithdrawCap();
        vm.expectRevert(); adapter.cancelPerBlockWithdrawCap();
        vm.stopPrank();
    }
    function testFuzz_capDirection(uint64 current, uint64 next) public {
        if (current != 0) _apply(current);
        adapter.setPerBlockWithdrawCap(next);
        // Compare effective exit throughput; zero represents unlimited throughput.
        uint256 currentThroughput = current == 0 ? type(uint256).max : current;
        uint256 nextThroughput = next == 0 ? type(uint256).max : next;
        bool delayed = nextThroughput < currentThroughput;
        assertEq(adapter.perBlockWithdrawCap(), delayed ? current : next);
        assertEq(adapter.perBlockWithdrawCapEta(), delayed ? vm.getBlockTimestamp() + 48 hours : 0);
    }
    function testFuzz_positiveCapResetsUntilFullExit(uint64 rawCap, uint8 rawBlocks) public {
        uint256 cap = bound(rawCap, 1, 1e12);
        uint256 blocks = bound(rawBlocks, 1, 16);
        uint256 principal = cap * blocks;
        token.mint(address(this), principal);
        adapter.deposit(principal);
        _apply(cap);
        uint256 paid;
        for (uint256 i; i < blocks; ++i) {
            paid += adapter.withdraw(type(uint256).max);
            assertEq(adapter.withdraw(type(uint256).max), 0);
            vm.roll(vm.getBlockNumber() + 1);
        }
        assertEq(paid, principal);
        assertEq(adapter.totalAssets(), 0);
        assertEq(token.balanceOf(address(this)), principal);
    }
    function test_pendingCapLeavesFullExitAvailable() public {
        token.mint(address(this), 1000);
        adapter.deposit(1000);
        adapter.setPerBlockWithdrawCap(1);
        assertEq(adapter.withdraw(1000), 1000);
    }
}
