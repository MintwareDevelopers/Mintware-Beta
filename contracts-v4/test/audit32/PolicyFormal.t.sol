// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";

/// @notice Halmos targets real production policy; no arithmetic-only surrogate.
/// check_* are symbolic targets, NOT automatically executed by forge test.
contract PolicyFormal is Test {
    MintwareMarketPolicy p;
    address constant ENGINE = address(0xE001);
    function setUp() public { p = new MintwareMarketPolicy(address(this)); }
    function check_freshIncreaseCannotExecute(uint16 fee) public {
        vm.assume(fee > 0 && fee <= 2000);
        p.configure(ENGINE, 0, fee, 0);
        (uint256 current, uint256 pending, uint256 eta) = p.settings(ENGINE, 0);
        assert(current == 0 && pending == fee && eta == block.timestamp + 48 hours);
        (bool ok,) = address(p).call(abi.encodeCall(p.configure, (ENGINE, 0, 0, 1)));
        assert(!ok);
    }
    function check_feeDecreaseImmediate(uint16 initial, uint16 reduced) public {
        vm.assume(initial > 0 && initial <= 2000 && reduced <= initial);
        p.configure(ENGINE, 0, initial, 0);
        vm.warp(block.timestamp + 48 hours);
        p.configure(ENGINE, 0, 0, 1);
        p.configure(ENGINE, 0, reduced, 0);
        (uint256 current, uint256 pending, uint256 eta) = p.settings(ENGINE, 0);
        assert(current == reduced && pending == 0 && eta == 0);
    }
    function check_overCeilingRejected(uint256 fee) public {
        vm.assume(fee > 2000);
        (bool ok,) = address(p).call(abi.encodeCall(p.configure, (ENGINE, 0, fee, 0)));
        assert(!ok);
        (uint256 current,,) = p.settings(ENGINE, 0);
        assert(current == 0);
    }
}
