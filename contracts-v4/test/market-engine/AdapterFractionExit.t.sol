// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MintwareERC4626YieldAdapter} from "../../src/vaults/MintwareERC4626YieldAdapter.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {EngineTestToken} from "./MarketEngineTestMocks.sol";

/// Fault-injection fixture: source shares remain ordinary transferable ERC-20s.
contract FractionSource is ERC4626 {
    uint8 public fault;
    bool public failTotal;
    uint256 public redeemLimit = type(uint256).max;
    bool public shortRedeem;
    constructor(IERC20 token) ERC20("Source share", "SRC") ERC4626(token) {}
    function setFault(uint8 mode, bool total) external { fault = mode; failTotal = total; }
    function setLimit(uint256 limit) external { redeemLimit = limit; }
    function setShort(bool short_) external { shortRedeem = short_; }
    function _fault() private view {
        uint8 mode = fault;
        if (mode == 1) revert("Source unavailable");
        if (mode == 2) { assembly ("memory-safe") { invalid() } }
        if (mode == 3) {
            assembly ("memory-safe") {
                let output := mload(0x40)
                mstore(output, 123)
                return(output, 0x20000) // 128 KiB: caller must not copy this payload.
            }
        }
        if (mode == 4) { assembly ("memory-safe") { return(0, 1) } }
    }
    function totalAssets() public view override returns (uint256) {
        if (failTotal) _fault();
        return super.totalAssets();
    }
    function previewRedeem(uint256 shares) public view override returns (uint256) {
        if (!failTotal) _fault();
        return super.previewRedeem(shares);
    }
    function maxRedeem(address owner) public view override returns (uint256) {
        return Math.min(redeemLimit, balanceOf(owner));
    }
    function redeem(uint256 shares, address receiver, address owner) public override returns (uint256 assets) {
        if (!shortRedeem) return super.redeem(shares, receiver, owner);
        // A short receipt must roll back the burn before the adapter transfers source shares.
        require(msg.sender == owner);
        assets = super.previewRedeem(shares) / 2;
        _burn(owner, shares);
        IERC20(asset()).transfer(receiver, assets);
    }
}

contract AdapterFractionExitTest is Test {
    EngineTestToken token;
    FractionSource source;
    MintwareERC4626YieldAdapter adapter;
    address receiver = address(0xBEEF);
    function setUp() public {
        token = new EngineTestToken("Asset", "A", 18);
        source = new FractionSource(token);
        adapter = new MintwareERC4626YieldAdapter(address(token), address(source), address(this), address(this));
        token.mint(address(this), 1000e18);
        token.approve(address(adapter), type(uint256).max);
        adapter.deposit(100e18);
    }
    function testFuzz_failed_preview_transfers_exact_source_quantity(uint96 fraction, uint8 mode, bool total) public {
        uint256 f = bound(fraction, 1, 1e18);
        source.setFault(uint8(bound(mode, 1, 4)), total);
        uint256 held = source.balanceOf(address(adapter));
        (uint256 assets, uint256 shares, bool complete) = adapter.withdrawFraction(f, receiver);
        assertTrue(complete);
        assertEq(assets, 0);
        assertEq(shares, Math.mulDiv(held, f, 1e18));
        assertEq(source.balanceOf(receiver), shares);
        assertEq(source.balanceOf(address(adapter)) + shares, held);
    }
    function test_partial_redemption_transfers_only_unburned_entitlement() public {
        source.setLimit(10e18);
        (uint256 assets, uint256 shares, bool complete) = adapter.withdrawFraction(0.5e18, receiver);
        assertTrue(complete); assertEq(assets, 10e18); assertEq(shares, 40e18);
        assertEq(source.balanceOf(address(adapter)), 50e18);
    }
    function test_short_redemption_is_rolled_back_before_in_kind_transfer() public {
        source.setShort(true);
        (uint256 assets, uint256 shares, bool complete) = adapter.withdrawFraction(0.5e18, receiver);
        assertTrue(complete); assertEq(assets, 0); assertEq(shares, 50e18);
        assertEq(token.balanceOf(receiver), 0);
        assertEq(source.totalSupply(), 100e18);
    }
    function test_per_block_cap_never_caps_source_share_transfer() public {
        adapter.setPerBlockWithdrawCap(10e18);
        vm.warp(block.timestamp + 48 hours);
        adapter.applyPerBlockWithdrawCap();
        (uint256 assets, uint256 shares, bool complete) = adapter.withdrawFraction(0.5e18, receiver);
        assertTrue(complete); assertEq(assets, 10e18); assertEq(shares, 40e18);
        (assets, shares, complete) = adapter.withdrawFraction(1e18, receiver);
        assertTrue(complete); assertEq(assets, 0); assertEq(shares, 50e18);
    }
    function test_only_vault_and_self_boundaries() public {
        vm.prank(receiver); vm.expectRevert(MintwareERC4626YieldAdapter.OnlyVault.selector);
        adapter.withdrawFraction(1e18, receiver);
        vm.expectRevert(MintwareERC4626YieldAdapter.NotSelf.selector);
        adapter.redeemFraction(1e18, receiver);
        vm.expectRevert(MintwareERC4626YieldAdapter.NotSelf.selector);
        adapter.fractionTransfer(token, receiver, 1);
    }
    function test_frozen_underlying_uses_source_shares() public {
        token.freezeRecipient(receiver);
        (uint256 assets, uint256 shares, bool complete) = adapter.withdrawFraction(1e18, receiver);
        assertTrue(complete); assertEq(assets, 0); assertEq(shares, 100e18);
    }
    function test_failed_share_read_and_idle_transfer_return_incomplete() public {
        vm.mockCall(address(source), abi.encodeCall(IERC20.balanceOf, (address(adapter))), hex"01");
        (uint256 assets, uint256 shares, bool complete) = adapter.withdrawFraction(1e18, receiver);
        assertFalse(complete); assertEq(assets, 0); assertEq(shares, 0);
        vm.clearMockedCalls();
        MintwareIdleYieldAdapter idle = new MintwareIdleYieldAdapter(address(token), address(this), address(this), 100e18);
        token.approve(address(idle), type(uint256).max); idle.deposit(100e18);
        token.freezeRecipient(receiver);
        (assets, shares, complete) = idle.withdrawFraction(1e18, receiver);
        assertFalse(complete); assertEq(assets, 0); assertEq(shares, 0);
        assertEq(idle.suppliedPrincipal(), 100e18); assertEq(token.balanceOf(address(idle)), 100e18);
    }

    function testFuzz_idle_fraction_tracks_principal(uint96 fraction) public {
        MintwareIdleYieldAdapter idle = new MintwareIdleYieldAdapter(address(token), address(this), address(this), 100e18);
        token.approve(address(idle), type(uint256).max);
        idle.deposit(100e18);
        token.mint(address(idle), 3e18);
        uint256 f = bound(fraction, 0, 1e18);
        (uint256 assets, uint256 shares, bool complete) = idle.withdrawFraction(f, receiver);
        uint256 expected = Math.mulDiv(103e18, f, 1e18);
        assertTrue(complete); assertEq(assets, expected); assertEq(shares, 0);
        assertEq(token.balanceOf(receiver), expected);
        assertEq(idle.suppliedPrincipal(), expected >= 100e18 ? 0 : 100e18 - expected);
    }
}
