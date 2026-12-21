// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MockERC20} from "./MockERC20.sol";

/// @notice Test-only pool receipt: stored balances are scaled, visible balances grow with the index.
/// Not a full Aave implementation; receipts are held and burned by the wrapper, never transferred.
contract MockRebasingAToken {
    using SafeERC20 for IERC20;

    MockERC20 public immutable underlying;
    uint256 public index = 1e27;
    uint256 public scaledTotalSupply;
    mapping(address => uint256) public scaledBalanceOf;

    constructor(MockERC20 underlying_) { underlying = underlying_; }

    function balanceOf(address account) public view returns (uint256) {
        return Math.mulDiv(scaledBalanceOf[account], index, 1e27);
    }

    function supply(uint256 assets) external {
        IERC20(address(underlying)).safeTransferFrom(msg.sender, address(this), assets);
        uint256 scaled = Math.mulDiv(assets, 1e27, index);
        scaledBalanceOf[msg.sender] += scaled;
        scaledTotalSupply += scaled;
    }

    function withdraw(uint256 assets) external {
        uint256 scaled = Math.mulDiv(assets, 1e27, index, Math.Rounding.Ceil);
        scaledBalanceOf[msg.sender] -= scaled;
        scaledTotalSupply -= scaled;
        IERC20(address(underlying)).safeTransfer(msg.sender, assets);
    }

    /// Accrual changes every holder's visible balance without changing any scaled balance.
    /// Mint matching reserve backing so this is funded yield, not an unbacked accounting increase.
    function accrue(uint256 bps) external {
        uint256 oldBacking = Math.mulDiv(scaledTotalSupply, index, 1e27);
        index = Math.mulDiv(index, 10_000 + bps, 10_000);
        underlying.mint(address(this), Math.mulDiv(scaledTotalSupply, index, 1e27) - oldBacking);
    }
}

/// @notice Static shares over rebasing aToken-like custody. ERC-4626 asset() is the original
/// underlying (USDC), as required by the launch path; the wrapper holds the rebasing receipts.
/// Optional exit fees go to a separate sink, so another holder does not receive or pay that fee.
contract MockStaticAToken4626 is ERC4626 {
    using SafeERC20 for IERC20;

    MockRebasingAToken public immutable aToken;
    uint256 public immutable exitFeeBps;
    address public constant FEE_SINK = address(0xFEE);
    bool public illiquid;

    constructor(MockRebasingAToken aToken_, uint256 feeBps)
        ERC20("Mock Static aToken", "stataMOCK") ERC4626(IERC20(address(aToken_.underlying())))
    {
        require(feeBps < 10_000);
        aToken = aToken_;
        exitFeeBps = feeBps;
    }

    function setIlliquid(bool value) external { illiquid = value; }

    function totalAssets() public view override returns (uint256) {
        return aToken.balanceOf(address(this));
    }

    function previewRedeem(uint256 shares) public view override returns (uint256) {
        uint256 gross = super.previewRedeem(shares);
        return gross - Math.mulDiv(gross, exitFeeBps, 10_000);
    }

    function previewWithdraw(uint256 assets) public view override returns (uint256) {
        return super.previewWithdraw(Math.mulDiv(assets, 10_000, 10_000 - exitFeeBps, Math.Rounding.Ceil));
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return illiquid ? 0 : previewRedeem(balanceOf(owner));
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        return illiquid ? 0 : balanceOf(owner);
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        super._deposit(caller, receiver, assets, shares);
        IERC20(asset()).forceApprove(address(aToken), assets);
        aToken.supply(assets);
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal override
    {
        uint256 gross = super.previewRedeem(shares);
        aToken.withdraw(gross);
        super._withdraw(caller, receiver, owner, assets, shares);
        IERC20(asset()).safeTransfer(FEE_SINK, gross - assets);
    }
}
