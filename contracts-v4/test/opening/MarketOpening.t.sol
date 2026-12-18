// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TestSwapRouter} from "../helpers/TestSwapRouter.sol";
import {EngineTestToken} from "../market-engine/MarketEngineTestMocks.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {MintwareMarketOpening} from "../../src/opening/MintwareMarketOpening.sol";
import {MintwareOpeningHook} from "../../src/opening/MintwareOpeningHook.sol";
import {MintwareOpeningMarketEngine} from "../../src/opening/MintwareOpeningMarketEngine.sol";

abstract contract OpeningFixture is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    PoolManager pm;
    TestSwapRouter swapRouter;
    EngineTestToken usdc;
    EngineTestToken tok;
    MintwareMarketOpening opening;
    MintwareOpeningHook hook;
    MintwareOpeningMarketEngine engine;
    MintwareIdleYieldAdapter a0;
    MintwareIdleYieldAdapter a1;
    PoolKey key;

    address team = makeAddr("team");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address trader = makeAddr("trader");

    uint256 constant TEAM_TOKENS = 1_000_000e18;
    uint256 constant MIN_FILL = 30_000e6;
    uint256 constant WALLET_CAP = 60_000e6;
    uint64 closesAt;

    function quoteFirst() internal pure virtual returns (bool);

    function setUp() public virtual {
        pm = new PoolManager(address(this));
        swapRouter = new TestSwapRouter(IPoolManager(address(pm)));
        address lo = address(0x1000);
        address hi = address(type(uint160).max - 1000);
        deployCodeTo("MarketEngineTestMocks.sol:EngineTestToken", abi.encode("USD Coin", "USDC", uint8(6)), quoteFirst() ? lo : hi);
        deployCodeTo("MarketEngineTestMocks.sol:EngineTestToken", abi.encode("Northfield", "NFS", uint8(18)), quoteFirst() ? hi : lo);
        usdc = EngineTestToken(quoteFirst() ? lo : hi);
        tok = EngineTestToken(quoteFirst() ? hi : lo);
        closesAt = uint64(block.timestamp + 7 days);
        opening = new MintwareMarketOpening(_terms());
        hook = _deployHook();
        opening.setHook(hook);
        key = opening.poolKey();

        tok.mint(team, TEAM_TOKENS);
        vm.prank(team); tok.approve(address(opening), type(uint256).max);
        address[4] memory people = [alice, bob, carol, trader];
        for (uint256 i; i < people.length; ++i) {
            usdc.mint(people[i], 1_000_000e6);
            tok.mint(people[i], 10_000_000e18);
            vm.startPrank(people[i]);
            usdc.approve(address(opening), type(uint256).max);
            tok.approve(address(opening), type(uint256).max);
            usdc.approve(address(swapRouter), type(uint256).max);
            tok.approve(address(swapRouter), type(uint256).max);
            vm.stopPrank();
        }
    }

    /// About $0.10 per token: tick ±299340 with a 6-decimal quote and an 18-decimal token.
    function _sqrtPrice() internal pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(quoteFirst() ? int24(299340) : int24(-299340));
    }

    function _terms() internal view returns (MintwareMarketOpening.Terms memory t) {
        t.poolManager = address(pm);
        t.token = address(tok);
        t.quote = address(usdc);
        t.team = team;
        t.admin = address(this);
        t.sqrtPriceX96 = _sqrtPrice();
        t.teamTokens = TEAM_TOKENS;
        t.minFill = MIN_FILL;
        t.walletCap = WALLET_CAP;
        t.closesAt = closesAt;
        t.lockSeconds = 90 days;
    }

    function _deployHook() internal returns (MintwareOpeningHook deployed) {
        bytes memory code = abi.encodePacked(type(MintwareOpeningHook).creationCode, abi.encode(address(pm), address(opening)));
        bytes32 hash = keccak256(code);
        for (uint256 i; ; ++i) {
            bytes32 salt = bytes32(i);
            address predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, hash)))));
            // beforeInitialize | beforeAddLiquidity | beforeSwap, and no other flag.
            if (uint160(predicted) & 0x3fff != 0x2880 || predicted.code.length != 0) continue;
            address created;
            assembly ("memory-safe") { created := create2(0, add(code, 32), mload(code), salt) }
            require(created == predicted, "hook deployment");
            return MintwareOpeningHook(created);
        }
    }

    function _commit() internal {
        vm.prank(team); opening.commit();
    }

    function _deployEngine() internal returns (MintwareOpeningMarketEngine e) {
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = address(pm);
        c.poolKey = key;
        c.quoteAsset = address(usdc);
        c.nonQuoteMark = address(hook);
        c.lifecycleModule = deployCode("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule");
        c.policy = address(new MintwareMarketPolicy(address(this)));
        c.initialOwner = address(opening);
        c.tickLower = TickMath.minUsableTick(200);
        c.tickUpper = TickMath.maxUsableTick(200);
        c.maxMarkAge = 1 hours;
        c.maxSpotMarkDeviationBps = 100;
        c.minInitialContribution = 1;
        c.principalCap = type(uint256).max;
        c.maxPositionBps = 10_000;
        c.recenterEdgeTicks = 200;
        c.maxRecenterTickMove = 200;
        c.recenterCooldown = 1 days;
        e = MintwareOpeningMarketEngine(deployCode("MintwareOpeningMarketEngine.sol:MintwareOpeningMarketEngine", abi.encode(c)));
    }

    function _setEngine() internal {
        engine = _deployEngine();
        a0 = new MintwareIdleYieldAdapter(address(engine.token0()), address(engine), address(this), type(uint256).max);
        a1 = new MintwareIdleYieldAdapter(address(engine.token1()), address(engine), address(this), type(uint256).max);
        opening.setEngine(engine, address(a0), address(a1), address(this));
    }

    function _pair(address who, uint256 amount) internal returns (uint256) {
        vm.prank(who); return opening.pair(amount);
    }

    function _openWith(uint256 a, uint256 b) internal {
        _commit(); _setEngine();
        _pair(alice, a); if (b != 0) _pair(bob, b);
        vm.warp(closesAt); opening.close();
    }

    function _swap(address who, bool buyToken, uint256 amount) internal {
        bool zeroForOne = buyToken ? quoteFirst() : !quoteFirst();
        vm.prank(who); swapRouter.swap(key, zeroForOne, amount);
    }

    function _spot() internal view returns (uint160 s) {
        (s,,,) = IPoolManager(address(pm)).getSlot0(key.toId());
    }
}

abstract contract MarketOpeningTests is OpeningFixture {
    // ── setup and the pool rules ─────────────────────────────────────────────

    function test_terms_reject_a_lock_under_90_days() public {
        MintwareMarketOpening.Terms memory t = _terms();
        t.lockSeconds = 89 days;
        vm.expectRevert(MintwareMarketOpening.InvalidTerms.selector);
        new MintwareMarketOpening(t);
    }

    function test_cap_is_team_tokens_at_the_named_price() public view {
        // ~$0.10 × 1,000,000 tokens ≈ $100,000.
        assertApproxEqRel(opening.cap(), 100_000e6, 0.01e18);
    }

    function test_commit_creates_the_pool_at_the_named_price() public {
        _commit();
        assertEq(_spot(), _sqrtPrice());
        assertEq(tok.balanceOf(address(opening)), TEAM_TOKENS);
    }

    function test_nobody_else_can_create_the_pool_first() public {
        vm.expectRevert();
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
        _commit(); // the opening still can, at its own price
        assertEq(_spot(), _sqrtPrice());
    }

    function test_no_trading_before_open() public {
        _commit(); _setEngine(); _pair(alice, 40_000e6);
        vm.expectRevert();
        _swap(trader, true, 100e6);
    }

    function test_nobody_but_the_engine_adds_to_the_pool() public {
        _openWith(40_000e6, 0);
        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(IPoolManager(address(pm)));
        usdc.mint(address(this), 1_000_000e6); tok.mint(address(this), 100_000_000e18);
        usdc.approve(address(lp), type(uint256).max); tok.approve(address(lp), type(uint256).max);
        vm.expectRevert();
        lp.modifyLiquidity(key, ModifyLiquidityParams(-887200, 887200, 1e15, bytes32(0)), "");
    }

    function test_engine_mints_only_through_the_opening() public {
        _openWith(40_000e6, 0);
        vm.startPrank(trader);
        usdc.approve(address(engine), type(uint256).max); tok.approve(address(engine), type(uint256).max);
        vm.expectRevert(MintwareOpeningMarketEngine.MintOnlyThroughOpening.selector);
        (uint256 x0, uint256 x1) = quoteFirst() ? (uint256(1_000e6), uint256(10_000e18)) : (uint256(10_000e18), uint256(1_000e6));
        engine.deposit(x0, x1, 1);
        vm.stopPrank();
    }

    function test_engine_is_fixed_before_pairing_and_set_once() public {
        _commit();
        vm.expectRevert(MintwareMarketOpening.WrongPhase.selector);
        _pair(alice, 1_000e6);
        _setEngine();
        MintwareOpeningMarketEngine other = _deployEngine();
        vm.expectRevert(MintwareMarketOpening.WrongPhase.selector);
        opening.setEngine(other, address(a0), address(a1), address(this));
    }

    function test_only_admin_binds_the_engine() public {
        _commit();
        MintwareOpeningMarketEngine e = _deployEngine();
        vm.prank(alice);
        vm.expectRevert(MintwareMarketOpening.NotAdmin.selector);
        opening.setEngine(e, address(0), address(0), address(0));
    }

    // ── pairing ──────────────────────────────────────────────────────────────

    function test_wallet_limit() public {
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP);
        vm.expectRevert(MintwareMarketOpening.WalletCapExceeded.selector);
        _pair(alice, 1);
    }

    function test_hard_cap_takes_only_what_fits_then_stops() public {
        _commit(); _setEngine();
        uint256 cap = opening.cap();
        _pair(alice, 60_000e6);
        uint256 taken = _pair(bob, 60_000e6);
        assertEq(taken, cap - 60_000e6);
        assertEq(opening.total(), cap);
        assertEq(usdc.balanceOf(bob), 1_000_000e6 - taken);
        vm.expectRevert(MintwareMarketOpening.CapReached.selector);
        _pair(carol, 1);
    }

    function test_no_pairing_after_the_close() public {
        _commit(); _setEngine();
        vm.warp(closesAt);
        vm.expectRevert(MintwareMarketOpening.Closed.selector);
        _pair(alice, 1_000e6);
    }

    // ── missed: full refunds ─────────────────────────────────────────────────

    function test_below_target_refunds_everyone_in_full() public {
        _commit(); _setEngine();
        _pair(alice, 10_000e6); _pair(bob, 5_000e6);
        vm.expectRevert(MintwareMarketOpening.NotClosable.selector);
        opening.close();
        vm.warp(closesAt); opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Missed));
        vm.prank(alice); opening.claim();
        vm.prank(bob); opening.claim();
        vm.prank(team); opening.claimTeam();
        assertEq(usdc.balanceOf(alice), 1_000_000e6);
        assertEq(usdc.balanceOf(bob), 1_000_000e6);
        assertEq(tok.balanceOf(team), TEAM_TOKENS);
        assertEq(engine.totalSupply(), 0);
        vm.prank(alice);
        vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector);
        opening.claim();
    }

    function test_engine_never_set_means_refund() public {
        _commit();
        vm.warp(closesAt); opening.close();
        vm.prank(team); opening.claimTeam();
        assertEq(tok.balanceOf(team), TEAM_TOKENS);
    }

    function test_stuck_open_falls_back_to_refunds_after_the_grace_period() public {
        _commit(); _setEngine();
        _pair(alice, 40_000e6);
        engine.pause(); // the open cannot deposit while the engine is paused
        vm.warp(closesAt);
        vm.expectRevert();
        opening.close();
        vm.expectRevert(MintwareMarketOpening.NotClosable.selector);
        opening.abandon();
        vm.warp(uint256(closesAt) + opening.REFUND_GRACE());
        opening.abandon();
        vm.prank(alice); opening.claim();
        vm.prank(team); opening.claimTeam();
        assertEq(usdc.balanceOf(alice), 1_000_000e6);
        assertEq(tok.balanceOf(team), TEAM_TOKENS);
    }

    function test_abandon_cannot_undo_an_open_market() public {
        _openWith(40_000e6, 0);
        vm.warp(uint256(closesAt) + 30 days);
        vm.expectRevert(MintwareMarketOpening.WrongPhase.selector);
        opening.abandon();
    }

    function test_team_that_never_committed_gets_nothing() public {
        vm.warp(closesAt); opening.close();
        vm.prank(team);
        vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector);
        opening.claimTeam();
    }

    // ── opened ───────────────────────────────────────────────────────────────

    function test_open_fills_the_pool_in_one_step_and_returns_unused_team_tokens() public {
        _openWith(40_000e6, 10_000e6);
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
        assertGt(engine.positionLiquidity(), 0);
        assertEq(_spot(), _sqrtPrice(), "opened at the named price");
        // Half the cap matched, so about half the team's tokens come back.
        assertApproxEqRel(tok.balanceOf(team), TEAM_TOKENS / 2, 0.02e18);
        assertApproxEqAbs(opening.teamShares(), opening.communityShares(), opening.communityShares() / 1000);
    }

    function test_reaching_the_cap_opens_early() public {
        _commit(); _setEngine();
        _pair(alice, 60_000e6); _pair(bob, 60_000e6);
        opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
        assertEq(tok.balanceOf(team), 0, "all team tokens used at the cap");
    }

    function test_trading_works_after_open() public {
        _openWith(40_000e6, 0);
        uint256 before = tok.balanceOf(trader);
        _swap(trader, true, 1_000e6);
        assertGt(tok.balanceOf(trader), before);
    }

    function test_backers_claim_by_what_they_paired_and_can_leave_at_once() public {
        _openWith(40_000e6, 10_000e6);
        vm.prank(alice); opening.claim();
        vm.prank(bob); opening.claim();
        assertApproxEqAbs(engine.balanceOf(alice), engine.balanceOf(bob) * 4, 4);
        uint256 shares = engine.balanceOf(bob);
        vm.prank(bob);
        (, uint256 out0, uint256 out1) = engine.withdraw(shares, bob, 0, 0);
        assertGt(out0, 0); assertGt(out1, 0);
        assertEq(engine.balanceOf(bob), 0);
    }

    function test_team_is_locked_for_the_full_term_with_no_early_release() public {
        _openWith(40_000e6, 0);
        vm.prank(team);
        vm.expectRevert(MintwareMarketOpening.StillLocked.selector);
        opening.claimTeam();
        vm.warp(opening.unlocksAt() - 1);
        vm.prank(team);
        vm.expectRevert(MintwareMarketOpening.StillLocked.selector);
        opening.claimTeam();
        vm.warp(opening.unlocksAt());
        vm.prank(team); opening.claimTeam();
        assertEq(engine.balanceOf(team), opening.teamShares());
    }

    function test_fees_are_shared_by_team_and_community_alike() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        for (uint256 i; i < 6; ++i) { _swap(trader, true, 2_000e6); _swap(trader, false, 20_000e18); }
        (uint256 fee0, uint256 fee1) = engine.harvest();
        assertGt(fee0, 0); assertGt(fee1, 0);
        // Fees land in the engine for every share; the team's locked shares are the same token, so they
        // earn exactly what an equal number of community shares earns. Nothing is redirected.
        assertEq(engine.balanceOf(address(opening)), opening.teamShares());
        assertApproxEqAbs(engine.balanceOf(alice), opening.communityShares(), 1);
    }

    // ── fluid in after opening ───────────────────────────────────────────────

    function test_anyone_can_add_in_the_pool_mix_after_open() public {
        _openWith(40_000e6, 0);
        _swap(trader, true, 3_000e6); // move the mix away from the opening
        uint256 supplyBefore = engine.totalSupply();
        (uint256 hq,) = opening.holdings();
        vm.prank(carol);
        (uint256 tokenIn, uint256 shares) = opening.add(4_000e6, type(uint256).max, 1);
        assertGt(tokenIn, 0);
        assertEq(engine.balanceOf(carol), shares);
        // A share of the pool in proportion to what was added (within rounding).
        assertApproxEqRel(shares, supplyBefore * 4_000e6 / hq, 0.005e18);
    }

    function test_add_refuses_more_token_than_the_payer_allows() public {
        _openWith(40_000e6, 0);
        (uint256 hq, uint256 ht) = opening.holdings();
        uint256 fair = 4_000e6 * ht / hq;
        // A large buy right before the add shifts the mix; the payer's limit stops it.
        _swap(trader, false, 300_000e18);
        vm.prank(carol);
        vm.expectRevert(MintwareMarketOpening.TokenInAboveMax.selector);
        opening.add(4_000e6, fair * 101 / 100, 1);
    }

    function test_add_is_closed_before_open() public {
        _commit(); _setEngine();
        vm.prank(carol);
        vm.expectRevert(MintwareMarketOpening.WrongPhase.selector);
        opening.add(1_000e6, type(uint256).max, 1);
    }

    // ── safety brake ─────────────────────────────────────────────────────────

    function test_pause_stops_adds_but_never_exits() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        engine.pause(); // this test contract is the guardian
        vm.prank(carol);
        vm.expectRevert();
        opening.add(1_000e6, type(uint256).max, 1);
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(shares, alice, 0, 0);
        assertEq(engine.balanceOf(alice), 0);
    }
}

contract MarketOpeningQuoteFirstTest is MarketOpeningTests {
    function quoteFirst() internal pure override returns (bool) { return true; }
}

contract MarketOpeningTokenFirstTest is MarketOpeningTests {
    function quoteFirst() internal pure override returns (bool) { return false; }
}
