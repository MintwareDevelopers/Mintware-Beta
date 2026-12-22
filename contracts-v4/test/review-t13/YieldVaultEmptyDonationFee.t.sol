// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {EarnAdapter} from "../payments/MintwareYieldVault.t.sol";

/// T13b regression for Slither rows a931c687 / 9e62f309: assets held at zero supply
/// and first-entry rounding belong in the high-water mark, never in performance gain.
contract YieldVaultEmptyDonationFeeT13 is Test {
    uint256 constant PRICE_SCALE = 1e27;
    MockERC20 token;
    EarnAdapter adapter;
    MintwareYieldVault vault;
    MintwareMarketPolicy policy;
    address recipient = address(0xFEE);
    address alice = makeAddr("alice");

    function setUp() public {
        token = new MockERC20("USD", "USD", 6);
        adapter = new EarnAdapter(token);
        vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        policy = new MintwareMarketPolicy(address(this));
        vault.setFeePolicy(policy);
        policy.configure(address(vault), 0, 1500, 0);
        policy.configure(address(vault), 1, uint160(recipient), 0);
        vm.warp(block.timestamp + 48 hours);
        policy.configure(address(vault), 0, 0, 1);
        policy.configure(address(vault), 1, 0, 1);
        token.mint(alice, 1_000_000e6);
        vm.prank(alice); token.approve(address(vault), type(uint256).max);
    }

    function _assertNoPrincipalFee(uint256 paid, uint256 roundingBound) internal {
        assertEq(vault.pendingFeeShares(), 0, "principal must not create pending fees");
        uint256 value = vault.previewRedeem(vault.balanceOf(alice));
        vault.accrue();
        vault.accrue(); // Crystallisation is idempotent without yield.
        assertEq(vault.feeSharesMinted(), 0);
        assertEq(vault.balanceOf(recipient), 0);
        assertEq(vault.previewRedeem(vault.balanceOf(alice)), value);
        assertLe(value, paid);
        assertLe(paid - value, roundingBound);
        uint256 shares = vault.balanceOf(alice);
        if (shares != 0) {
            vm.prank(alice);
            assertEq(vault.redeem(shares, alice, alice), value);
        }
    }

    function _run(uint256 donation, uint256 amount, bool sourceDonation) internal {
        token.mint(sourceDonation ? address(adapter) : address(vault), donation);
        token.mint(alice, amount);
        uint256 predicted = vault.previewDeposit(amount);
        vm.prank(alice);
        assertEq(vault.deposit(amount, alice), predicted);
        assertEq(vault.highWaterMark(), Math.mulDiv(
            donation + amount + 1, PRICE_SCALE, predicted + vault.VIRTUAL(), Math.Rounding.Ceil
        ));
        // S=floor(D*V/(R+1)); D - floor(S*(R+D+1)/(S+V)) = ceil((D*V-S*(R+1))/(S+V)).
        // The remainder is < R+1, so loss is at most ceil((R+1)/V) asset base units,
        // including deposits that round to zero shares. With R=0, 1 or 4 this is <=1 wei.
        _assertNoPrincipalFee(amount, Math.ceilDiv(donation + 1, vault.VIRTUAL()));
    }

    function test_control_noDonation_noFee() public { _run(0, 1000e6, false); }
    function test_oneWeiDonation_noPrincipalFee() public { _run(1, 1000e6, false); }
    function test_fourWeiDonation_noPrincipalFee() public { _run(4, 1000e6, false); }
    function test_largeDonation_noPrincipalFee() public { _run(1000e6, 1000e6, false); }
    function test_zeroShareDeposit_noPrincipalFee() public { _run(1000e6, 1, false); }

    function testFuzz_emptyDonation_noPrincipalFee(uint96 donation, uint96 rawAmount, bool sourceDonation) public {
        _run(donation, bound(rawAmount, 1, type(uint96).max), sourceDonation);
    }

    function testFuzz_firstMint_noPrincipalFee(uint96 donation, uint96 rawShares) public {
        token.mint(address(vault), donation);
        uint256 shares = bound(rawShares, 1, type(uint96).max);
        uint256 predicted = vault.previewMint(shares);
        token.mint(alice, predicted);
        vm.prank(alice);
        assertEq(vault.mint(shares, alice), predicted);
        assertEq(vault.highWaterMark(), Math.mulDiv(
            donation + predicted + 1, PRICE_SCALE, shares + vault.VIRTUAL(), Math.Rounding.Ceil
        ));
        // mint() rounds the required asset payment up by <1 base unit; redemption rounds down.
        _assertNoPrincipalFee(predicted, 1);
    }

    function test_emptyAccrue_includesCurrentAssets() public {
        token.mint(address(vault), 1);
        token.mint(address(adapter), 3);
        vault.accrue();
        assertEq(vault.highWaterMark(), 5 * PRICE_SCALE / vault.VIRTUAL());
        assertEq(vault.feeSharesMinted(), 0);
    }

    function test_afterFullExit_dustDoesNotTaxNextPrincipal() public {
        _run(4, 1000e6, false);
        assertEq(vault.totalSupply(), 0);
        assertEq(vault.totalAssets(), 4);
        vm.prank(alice); vault.deposit(777e6, alice);
        _assertNoPrincipalFee(777e6, 1);
    }

    function test_realYieldAfterFirstDeposit_stillCharged() public {
        token.mint(address(vault), 4);
        vm.prank(alice); vault.deposit(1000e6, alice);
        assertEq(vault.pendingFeeShares(), 0);
        token.mint(address(adapter), 100e6);
        assertGt(vault.pendingFeeShares(), 0);
        vault.accrue();
        assertApproxEqAbs(vault.previewRedeem(vault.balanceOf(recipient)), 15e6, 2);
        assertApproxEqAbs(vault.previewRedeem(vault.balanceOf(alice)), 1085e6, 2);
    }

    function test_firstDeposit_sourceLossDoesNotLowerEntryBasis() public {
        token.mint(address(vault), 4);
        adapter.setDepositFee(100);
        vm.prank(alice); vault.deposit(1000e6, alice);
        uint256 mark = vault.highWaterMark();
        token.mint(address(adapter), 10e6); // Recover the source's 1% entry fee.
        vault.accrue();
        assertEq(vault.feeSharesMinted(), 0);
        assertEq(vault.highWaterMark(), mark);
        token.mint(address(adapter), 100e6);
        vault.accrue();
        assertApproxEqAbs(vault.previewRedeem(vault.balanceOf(recipient)), 15e6, 2);
    }
}
