// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MarketEngineFixture} from "./MarketEngineCore.t.sol";

/// @notice Regression for self-audit 2026-12 ENGINE-01: entries are priced holder-favourably
///         (contribution at min(mark, spot), existing NAV at max(mark, spot)), so a deposit→withdraw
///         round trip can never gain at either price, whichever side of spot the mark sits on.
contract MarketEngineEntryMarkTest is MarketEngineFixture {
    address mallory = makeAddr("mallory");

    // Fixture pool sits at sqrtPrice 1:1 and is not traded here; token0 is the quote asset.
    function _spotValue(uint256 a0, uint256 a1) internal pure returns (uint256) {
        return a0 + a1;
    }

    function _markValue(uint256 a0, uint256 a1, uint256 markWad) internal pure returns (uint256) {
        return a0 + a1 * markWad / 1e18;
    }

    function _roundTrips(uint256 markWad, bool depositNonQuote, uint256 loops)
        internal
        returns (uint256 out0, uint256 out1)
    {
        _deposit(alice, 100e18, 100e18);
        _deployBand();
        mark.set(markWad, uint64(block.timestamp));
        if (depositNonQuote) token1.mint(mallory, 100e18);
        else token0.mint(mallory, 100e18);
        vm.startPrank(mallory);
        token0.approve(address(engine), type(uint256).max);
        token1.approve(address(engine), type(uint256).max);
        for (uint256 i; i < loops; ++i) {
            uint256 bal = depositNonQuote ? token1.balanceOf(mallory) : token0.balanceOf(mallory);
            uint256 s = depositNonQuote ? engine.deposit(0, bal, 1) : engine.deposit(bal, 0, 1);
            engine.withdraw(s, mallory, 0, 0);
        }
        vm.stopPrank();
        return (token0.balanceOf(mallory), token1.balanceOf(mallory));
    }

    function test_markAboveSpot_nonQuoteRoundTripNeverGains() public {
        (uint256 o0, uint256 o1) = _roundTrips(1.049e18, true, 20);
        assertLe(_spotValue(o0, o1), 100e18, "gain at spot");
        assertLe(_markValue(o0, o1, 1.049e18), _markValue(0, 100e18, 1.049e18), "gain at mark");
        uint256 aliceShares = engine.balanceOf(alice);
        vm.prank(alice);
        (, uint256 a0, uint256 a1) = engine.withdraw(aliceShares, alice, 0, 0);
        assertGe(_spotValue(a0, a1) + 1e6, 200e18, "holder diluted at spot");
    }

    function test_markBelowSpot_quoteRoundTripNeverGains() public {
        (uint256 o0, uint256 o1) = _roundTrips(0.953e18, false, 20);
        assertLe(_spotValue(o0, o1), 100e18, "gain at spot");
        assertLe(_markValue(o0, o1, 0.953e18), 100e18, "gain at mark");
        uint256 aliceShares = engine.balanceOf(alice);
        vm.prank(alice);
        (, uint256 a0, uint256 a1) = engine.withdraw(aliceShares, alice, 0, 0);
        assertGe(_markValue(a0, a1, 0.953e18) + 1e6, _markValue(100e18, 100e18, 0.953e18), "holder diluted at mark");
    }

    function test_markEqualsSpot_entryFavorsExistingHolders() public {
        _deposit(alice, 100e18, 100e18);
        _deployBand();
        uint256 supply = engine.totalSupply();
        uint256 nav = engine.totalNav();
        uint256 s = _deposit(bob, 50e18, 50e18);
        assertGt(s, 0);
        assertLt(s, supply * 100e18 / nav, "entry rounding belongs to existing holders");
        assertGe(engine.totalNav() * supply, nav * engine.totalSupply(), "existing holders are not diluted");
        vm.prank(bob);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(s, bob, 0, 0);
        assertEq(burned, s);
        assertLe(out0 + out1, 100e18, "no round-trip gain at unchanged spot");
    }
}
