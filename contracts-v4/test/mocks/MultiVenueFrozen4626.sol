// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MockERC4626} from "./MockERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
/// @notice Test-only source: known zero earnings unless explicitly donated; freeze preserves NAV.
contract MultiVenueFrozen4626 is MockERC4626 {
    constructor(IERC20 token) MockERC4626(token) {}
    function maxWithdraw(address owner) public view override returns (uint256) {
        return failWithdrawals ? 0 : super.maxWithdraw(owner);
    }
    function maxDeposit(address owner) public view override returns (uint256) {
        return failWithdrawals ? 0 : super.maxDeposit(owner);
    }
}
