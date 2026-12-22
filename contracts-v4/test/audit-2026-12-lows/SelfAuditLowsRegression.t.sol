// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Regression tests for the 2026-12 self-audit LOW findings ENGINE-02/03 and RWAPAY-02/06.
// Run: forge test --match-path 'contracts-v4/test/audit-2026-12-lows/*'

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {MarketEngineFixture, MarketEngineCoreHarness} from "../market-engine/MarketEngineCore.t.sol";
import {EngineTestAdapter, EngineTestMark, EngineTestToken} from "../market-engine/MarketEngineTestMocks.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {EarnAdapter} from "../payments/MintwareYieldVault.t.sol";
import {WrapperIssuerFixture} from "../rwa/MintwareRwaWrapper.t.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

// ── ENGINE-02 ────────────────────────────────────────────────────────────────

contract LowsEngine02RecallIdle is MarketEngineFixture {
    function test_strangerCannotRecallIdle_evenWhilePaused() public {
        _deposit(alice, 100e18, 100e18);
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        engine.recallIdle(type(uint256).max, type(uint256).max);
        engine.pause();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        engine.recallIdle(1, 1);
        assertEq(adapter0.totalAssets(), 100e18);
        assertEq(adapter1.totalAssets(), 100e18);
    }

    function test_ownerCanRecall_includingWhilePaused() public {
        _deposit(alice, 100e18, 100e18);
        engine.pause();
        engine.recallIdle(40e18, 0);
        assertEq(adapter0.totalAssets(), 60e18);
        assertEq(token0.balanceOf(address(engine)), 40e18);
    }

    function test_confirmedKeeperCanRecall_pendingCannot() public {
        _deposit(alice, 100e18, 100e18);
        address bot = makeAddr("bot");
        MintwareMarketLifecycleModule(address(engine)).keeperConfigure(0, uint160(bot), 0);
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bot));
        engine.recallIdle(1, 0); // still only pending
        vm.warp(block.timestamp + 48 hours);
        MintwareMarketLifecycleModule(address(engine)).keeperConfigure(0, 0, 1);
        vm.prank(bot);
        engine.recallIdle(10e18, 0);
        assertEq(adapter0.totalAssets(), 90e18);
    }

    function test_holderExitStillRecallsItsOwnShare() public {
        _deposit(alice, 100e18, 100e18);
        uint256 shares = engine.balanceOf(alice);
        uint256 b0 = token0.balanceOf(alice);
        vm.prank(alice);
        engine.withdraw(shares / 2, alice, 0, 0);
        assertApproxEqAbs(token0.balanceOf(alice) - b0, 50e18, 2);
    }
}

// ── ENGINE-03 ────────────────────────────────────────────────────────────────

/// Token that reverts on zero-value transfers.
contract LowsNoZeroToken is ERC20 {
    constructor() ERC20("X", "X") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
    function _update(address from, address to, uint256 amount) internal override {
        if (from != address(0) && to != address(0)) require(amount != 0, "zero transfer");
        super._update(from, to, amount);
    }
}

contract LowsEngine03ZeroTransferToken is Test {
    PoolManager pm;
    EngineTestToken quote;
    LowsNoZeroToken quirky;
    MarketEngineCoreHarness engine;
    EngineTestAdapter adapter0;
    EngineTestAdapter adapter1;
    address alice = makeAddr("alice");

    function setUp() public {
        MintwareMarketPolicy marketPolicy = new MintwareMarketPolicy(address(this));
        pm = new PoolManager(address(this));
        quote = new EngineTestToken("Q", "Q", 18);
        quirky = new LowsNoZeroToken();
        (address t0, address t1) = address(quote) < address(quirky)
            ? (address(quote), address(quirky)) : (address(quirky), address(quote));
        PoolKey memory key = PoolKey(Currency.wrap(t0), Currency.wrap(t1), 3000, 60, IHooks(address(0)));
        pm.initialize(key, 79228162514264337593543950336);
        EngineTestMark mark = new EngineTestMark(address(quirky), address(quote));
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = address(pm); c.poolKey = key; c.quoteAsset = address(quote); c.nonQuoteMark = address(mark);
        c.lifecycleModule = address(module); c.policy = address(marketPolicy); c.initialOwner = address(this);
        c.tickLower = -600; c.tickUpper = 600; c.maxMarkAge = 1 days; c.maxSpotMarkDeviationBps = 500;
        c.minInitialContribution = 1e18; c.principalCap = 1_000_000e18; c.maxPositionBps = 8000;
        c.recenterEdgeTicks = 120; c.maxRecenterTickMove = 600; c.recenterCooldown = 1 hours;
        engine = new MarketEngineCoreHarness(c, address(module).codehash);
        adapter0 = new EngineTestAdapter(IERC20(t0)); adapter1 = new EngineTestAdapter(IERC20(t1));
        adapter0.bind(address(engine)); adapter1.bind(address(engine));
        engine.configureAdapters(address(adapter0), address(adapter1));
        engine.activate();
        quote.mint(alice, 1000e18); quirky.mint(alice, 1000e18);
        vm.startPrank(alice);
        quote.approve(address(engine), type(uint256).max); quirky.approve(address(engine), type(uint256).max);
        vm.stopPrank();
    }

    function test_zeroTransferRevertingLegIsDelivered() public {
        bool quoteIs0 = address(quote) < address(quirky);
        vm.startPrank(alice);
        engine.deposit(quoteIs0 ? 100e18 : 0, quoteIs0 ? 0 : 100e18, 1);
        engine.deposit(quoteIs0 ? 0 : 100e18, quoteIs0 ? 100e18 : 0, 1);
        uint256 shares = engine.balanceOf(alice);
        uint256 q0 = quote.balanceOf(alice);
        uint256 x0 = quirky.balanceOf(alice);
        (uint256 burned,,) = engine.withdraw(shares, alice, 0, 0);
        vm.stopPrank();
        assertEq(burned, shares, "complete exit burns all shares");
        assertEq(engine.balanceOf(alice), 0);
        assertApproxEqAbs(quote.balanceOf(alice) - q0, 100e18, 2);
        assertApproxEqAbs(quirky.balanceOf(alice) - x0, 100e18, 2);
    }

    /// A quirky leg with nothing owed is never transferred (zero payouts are skipped).
    function test_singleLegHolderExitsWithoutTouchingQuirkyToken() public {
        bool quoteIs0 = address(quote) < address(quirky);
        vm.startPrank(alice);
        engine.deposit(quoteIs0 ? 100e18 : 0, quoteIs0 ? 0 : 100e18, 1);
        uint256 shares = engine.balanceOf(alice);
        (uint256 burned,,) = engine.withdraw(shares, alice, 0, 0);
        vm.stopPrank();
        assertEq(burned, shares);
    }
}

// ── RWAPAY-02 ────────────────────────────────────────────────────────────────

contract LowsRwaPay02RefillEvent is Test {
    event Refilled(bytes32 indexed refillId, address indexed member, address indexed destination, uint256 delivered, uint256 sharesBurned);

    MockERC20 token;
    EarnAdapter adapter;
    MintwareYieldVault vault;
    MintwarePaymentGateway gateway;
    address alice = address(0xA11CE);
    address buffer = address(0xCAFE);

    function setUp() public {
        token = new MockERC20("USD", "USD", 6);
        adapter = new EarnAdapter(token);
        vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        gateway = new MintwarePaymentGateway(address(vault), address(this));
        vault.setGateway(address(gateway));
        token.mint(alice, 1_000e6);
        vm.startPrank(alice);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(1_000e6, alice);
        gateway.proposeBuffer(buffer);
        vm.stopPrank();
        vm.warp(200_000);
        vm.prank(alice);
        gateway.acceptBuffer();
    }

    function _reportedBurn() internal returns (uint256 reported, bool found) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("Refilled(bytes32,address,address,uint256,uint256)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(gateway) && logs[i].topics[0] == sig) {
                (, reported) = abi.decode(logs[i].data, (uint256, uint256));
                found = true;
            }
        }
    }

    function test_partialRefillEmitsActualBurn() public {
        adapter.setLiquid(100e6);
        uint256 before = vault.balanceOf(alice);
        uint256 req = vault.convertToShares(500e6);
        vm.recordLogs();
        assertEq(gateway.refill(bytes32(uint256(1)), alice, req), 100e6);
        (uint256 reported, bool found) = _reportedBurn();
        assertTrue(found);
        assertEq(reported, before - vault.balanceOf(alice));
        assertLt(reported, req);
    }

    function test_fullRefillEmitsRequestedBurn() public {
        uint256 before = vault.balanceOf(alice);
        uint256 req = vault.convertToShares(100e6);
        vm.recordLogs();
        gateway.refill(bytes32(uint256(2)), alice, req);
        (uint256 reported,) = _reportedBurn();
        assertEq(reported, before - vault.balanceOf(alice));
        assertEq(reported, req);
    }
}

// ── RWAPAY-06 ────────────────────────────────────────────────────────────────

contract LowsRwaPay06FulfilDonation is Test {
    WrapperIssuerFixture token;
    MintwareRwaWrapper w;
    address alice = address(0xa);
    address bob = address(0xb);

    function setUp() public {
        token = new WrapperIssuerFixture();
        w = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, true,
            MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), token.isRebasing.selector),
            MintwareRwaWrapper.RedemptionMode.Async);
        token.setEligible(address(this)); token.setEligible(address(w)); token.setEligible(bob);
        w.proposeAddition(address(this)); vm.warp(block.timestamp + 48 hours); w.confirmAddition(address(this));
        token.issue(address(this), 10000); token.approve(address(w), type(uint256).max);
        w.deposit(1000, alice);
        token.issue(bob, 10);
        vm.prank(alice); w.requestRedeem(500, alice, alice);
        token.seize(address(w), 250); // shortfall: backing 750 vs 1000 supply
    }

    function test_donationCannotGriefFulfil_andEarmarkIsLiveQuote() public {
        uint256 quote = w.convertToAssets(500);
        assertEq(quote, 375);
        vm.prank(bob); token.transfer(address(w), 2);
        uint256 live = w.convertToAssets(500);
        assertGe(live, quote);
        w.fulfillRedeem(alice, 500, quote);
        assertEq(w.claimableRedeemAssets(alice), live, "earmark is the live quote, not the issuer's argument");
    }

    function test_floorAboveQuoteReverts() public {
        vm.expectRevert(MintwareRwaWrapper.InvalidAmount.selector);
        w.fulfillRedeem(alice, 500, 376);
    }
}
