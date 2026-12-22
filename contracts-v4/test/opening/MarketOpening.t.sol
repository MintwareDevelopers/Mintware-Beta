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
        a0 = new MintwareIdleYieldAdapter(lo, address(0), address(this), type(uint256).max);
        a1 = new MintwareIdleYieldAdapter(hi, address(0), address(this), type(uint256).max);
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
        t.adapterCodehashes = new bytes32[](2);
        t.adapterCodehashes[0] = address(a0).codehash;
        t.adapterCodehashes[1] = address(a1).codehash;
    }

    function _deployHook() internal returns (MintwareOpeningHook deployed) {
        bytes memory code = abi.encodePacked(type(MintwareOpeningHook).creationCode, abi.encode(address(pm), address(opening)));
        bytes32 hash = keccak256(code);
        // Reuse the 85-byte CREATE2 preimage; only its salt changes between candidates.
        bytes memory buf = abi.encodePacked(bytes1(0xff), address(this), bytes32(0), hash);
        for (uint256 i; ; ++i) {
            bytes32 salt = bytes32(i);
            assembly ("memory-safe") { mstore(add(buf, 53), i) }
            address predicted = address(uint160(uint256(keccak256(buf))));
            // Initialization, liquidity fee routing, and beforeSwap; exact permissions.
            if (uint160(predicted) & 0x3fff != 0x2f83 || predicted.code.length != 0) continue;
            address created;
            assembly ("memory-safe") { created := create2(0, add(code, 32), mload(code), salt) }
            require(created == predicted, "hook deployment");
            return MintwareOpeningHook(created);
        }
    }

    function _commit() internal {
        vm.prank(team); opening.commit();
    }

    function _engineConfig() internal returns (MintwareMarketEngineCore.MarketConfig memory c) {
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
    }

    function _deployEngine() internal returns (MintwareOpeningMarketEngine) {
        return _engineWith(_engineConfig());
    }

    function _engineWith(MintwareMarketEngineCore.MarketConfig memory c) internal returns (MintwareOpeningMarketEngine) {
        return MintwareOpeningMarketEngine(deployCode("MintwareOpeningMarketEngine.sol:MintwareOpeningMarketEngine", abi.encode(c)));
    }

    function _setEngine() internal {
        engine = _deployEngine();
        a0.setVault(address(engine));
        a1.setVault(address(engine));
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

    function _bindCandidate(MintwareOpeningMarketEngine candidate) internal {
        a0.setVault(address(candidate));
        a1.setVault(address(candidate));
        opening.setEngine(candidate, address(a0), address(a1), address(this));
    }

    function test_setEngine_rejects_each_identity_and_range_mismatch() public {
        _commit();
        MintwareOpeningMarketEngine e = _deployEngine();
        bytes[7] memory calls = [
            abi.encodeWithSignature("opening()"), abi.encodeWithSignature("owner()"),
            abi.encodeWithSignature("nonQuoteMark()"), abi.encodeWithSignature("quoteAsset()"),
            abi.encodeWithSignature("totalSupply()"), abi.encodeWithSignature("tickLower()"),
            abi.encodeWithSignature("tickUpper()")
        ];
        for (uint256 i; i < calls.length; ++i) {
            vm.mockCall(address(e), calls[i], abi.encode(uint256(1)));
            vm.expectRevert(MintwareMarketOpening.BadEngine.selector);
            opening.setEngine(e, address(a0), address(a1), address(this));
            vm.clearMockedCalls();
        }
    }

    function test_constructor_requires_nonempty_nonzero_adapter_hashes() public {
        MintwareMarketOpening.Terms memory t = _terms();
        t.adapterCodehashes = new bytes32[](0);
        vm.expectRevert(MintwareMarketOpening.InvalidTerms.selector); new MintwareMarketOpening(t);
        t.adapterCodehashes = new bytes32[](1);
        vm.expectRevert(MintwareMarketOpening.InvalidTerms.selector); new MintwareMarketOpening(t);
    }

    function test_setEngine_rejects_insufficient_principal_cap() public {
        _commit();
        MintwareMarketEngineCore.MarketConfig memory c = _engineConfig();
        c.principalCap = 2 * opening.cap() - 1;
        MintwareOpeningMarketEngine e = _engineWith(c);
        vm.expectRevert(MintwareMarketOpening.PrincipalMustBeUncapped.selector);
        opening.setEngine(e, address(a0), address(a1), address(this));
    }

    function test_setEngine_rejects_minimum_above_min_fill() public {
        _commit();
        MintwareMarketEngineCore.MarketConfig memory c = _engineConfig();
        c.minInitialContribution = MIN_FILL + 1;
        MintwareOpeningMarketEngine e = _engineWith(c);
        vm.expectRevert(MintwareMarketOpening.InitialContributionTooHigh.selector);
        opening.setEngine(e, address(a0), address(a1), address(this));
    }

    function test_setEngine_rejects_partial_position_limit() public {
        _commit();
        MintwareMarketEngineCore.MarketConfig memory c = _engineConfig();
        c.maxPositionBps = 9999;
        MintwareOpeningMarketEngine e = _engineWith(c);
        vm.expectRevert(MintwareMarketOpening.PositionMustBeFullRange.selector);
        opening.setEngine(e, address(a0), address(a1), address(this));
    }

    function test_setEngine_accepts_exact_limits_and_opening_owned_policy() public {
        _commit();
        MintwareMarketEngineCore.MarketConfig memory c = _engineConfig();
        c.minInitialContribution = MIN_FILL;
        c.principalCap = type(uint256).max;
        c.policy = address(new MintwareMarketPolicy(address(opening)));
        engine = _engineWith(c);
        _bindCandidate(engine);
        _pair(alice, MIN_FILL);
        vm.warp(closesAt); opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
    }

    function test_setEngine_rejects_live_or_pending_external_protocol_fee() public {
        _commit();
        MintwareOpeningMarketEngine e = _deployEngine();
        MintwareMarketPolicy policy = e.policy();
        policy.configure(address(e), 0, 1000, 0);
        vm.expectRevert(MintwareMarketOpening.BadPolicy.selector);
        opening.setEngine(e, address(a0), address(a1), address(this));
        vm.warp(block.timestamp + 48 hours);
        policy.configure(address(e), 0, 0, 1);
        vm.expectRevert(MintwareMarketOpening.BadPolicy.selector);
        opening.setEngine(e, address(a0), address(a1), address(this));
        policy.configure(address(e), 0, 0, 0);
        _bindCandidate(e);
    }

    function test_setEngine_rejects_each_nonallowlisted_adapter_and_empty_code() public {
        _commit();
        MintwareOpeningMarketEngine e = _deployEngine();
        vm.expectRevert(abi.encodeWithSelector(MintwareMarketOpening.AdapterNotAllowed.selector, address(usdc)));
        opening.setEngine(e, address(usdc), address(a1), address(this));
        vm.expectRevert(abi.encodeWithSelector(MintwareMarketOpening.AdapterNotAllowed.selector, address(tok)));
        opening.setEngine(e, address(a0), address(tok), address(this));
        vm.expectRevert(abi.encodeWithSelector(MintwareMarketOpening.AdapterNotAllowed.selector, alice));
        opening.setEngine(e, alice, address(a1), address(this));
    }

    function test_close_batches_exact_fills_without_claim_order_dust() public {
        _commit(); _setEngine();
        uint256 expected;
        for (uint256 i; i < 101; ++i) {
            address backer = address(uint160(0x100000 + i));
            usdc.mint(backer, 2_000e6);
            vm.startPrank(backer);
            usdc.approve(address(opening), 2_000e6);
            opening.pair(2_000e6);
            vm.stopPrank();
        }
        vm.warp(closesAt); opening.close();
        assertEq(opening.closeCursor(), 100);
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Pairing));
        vm.expectRevert(MintwareMarketOpening.Closed.selector); _pair(alice, 1);
        opening.close();
        for (uint256 i; i < 101; ++i) {
            address backer = address(uint160(0x100000 + i));
            expected += opening.filled(backer);
            vm.prank(backer); opening.claim();
        }
        assertEq(opening.totalFilled(), expected);
        assertLe(expected, opening.cap());
        assertEq(usdc.balanceOf(address(opening)), 0);
    }

    // ── pairing ──────────────────────────────────────────────────────────────

    function test_wallet_limit() public {
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP);
        vm.expectRevert(MintwareMarketOpening.WalletCapExceeded.selector);
        _pair(alice, 1);
    }

    function test_over_cap_accepts_every_commit_and_refunds_the_unfilled_remainder() public {
        _commit(); _setEngine();
        _pair(alice, WALLET_CAP);
        assertEq(_pair(bob, WALLET_CAP), WALLET_CAP);
        _pair(carol, 123);
        assertEq(opening.total(), 2 * WALLET_CAP + 123);
        vm.warp(closesAt); opening.close();
        uint256 sum;
        address[3] memory people = [alice, bob, carol];
        for (uint256 i; i < people.length; ++i) {
            uint256 fill = opening.filled(people[i]);
            sum += fill;
            vm.prank(people[i]); opening.claim();
            assertEq(usdc.balanceOf(people[i]), 1_000_000e6 - fill);
        }
        assertEq(opening.totalFilled(), sum);
        assertLe(sum, opening.cap());
        assertEq(usdc.balanceOf(address(opening)), 0, "every refund funded; no last-claim advantage");
    }

    function testFuzz_fills_conserve_and_never_exceed_cap(uint256 a, uint256 b, uint256 c) public {
        a = bound(a, 1, WALLET_CAP);
        b = bound(b, 1, WALLET_CAP);
        c = bound(c, 1, WALLET_CAP);
        _commit(); _setEngine();
        _pair(alice, a); _pair(bob, b); _pair(carol, c);
        vm.warp(closesAt); opening.close();
        address[3] memory people = [alice, bob, carol];
        uint256 sum;
        for (uint256 i; i < 3; ++i) {
            uint256 committed = opening.paid(people[i]);
            uint256 fill = opening.phase() == MintwareMarketOpening.Phase.Missed ? 0 : opening.filled(people[i]);
            sum += fill;
            vm.prank(people[i]); opening.claim();
            uint256 refund = usdc.balanceOf(people[i]) - (1_000_000e6 - committed);
            assertEq(fill + refund, committed);
        }
        assertLe(sum, opening.cap());
        assertEq(usdc.balanceOf(address(opening)), 0);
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
        assertEq(opening.filled(alice), 0);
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

    function test_guardian_cannot_veto_close_and_timeout_retires_guardian() public {
        _commit(); _setEngine(); _pair(alice, 40_000e6);
        assertEq(engine.guardian(), address(0));
        vm.expectRevert(); engine.pause();
        vm.warp(closesAt); opening.close();
        assertEq(engine.guardian(), address(0));
        opening.pauseEngine();
        vm.expectRevert(MintwareMarketOpening.PauseNotExpired.selector); opening.resumeEngine();
        vm.warp(block.timestamp + 1 days);
        vm.prank(alice); opening.resumeEngine();
        assertFalse(engine.paused());
        assertEq(engine.guardian(), address(0));
        vm.expectRevert(); opening.pauseEngine();
        vm.prank(carol); opening.add(1_000e6, type(uint256).max, 1);
    }

    function test_stuck_non_guardian_open_can_be_abandoned() public {
        _commit(); _setEngine(); _pair(alice, 40_000e6);
        // A broken token remains a genuine liveness failure outside the guardian's control.
        vm.mockCallRevert(address(usdc), abi.encodeWithSelector(usdc.transferFrom.selector), "unavailable");
        vm.warp(closesAt);
        vm.expectRevert(); opening.close();
        vm.expectRevert(MintwareMarketOpening.NotClosable.selector); opening.abandon();
        vm.warp(uint256(closesAt) + opening.REFUND_GRACE());
        opening.abandon();
        vm.clearMockedCalls();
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

    function test_reaching_the_cap_still_waits_for_every_backer() public {
        _commit(); _setEngine();
        _pair(alice, 60_000e6); _pair(bob, 60_000e6);
        vm.expectRevert(MintwareMarketOpening.NotClosable.selector); opening.close();
        _pair(carol, 1_000e6);
        vm.warp(closesAt); opening.close();
        assertEq(uint8(opening.phase()), uint8(MintwareMarketOpening.Phase.Opened));
        assertLe(opening.totalFilled(), opening.cap());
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

    function _feeBalance(address who, bool first) internal view returns (uint256) {
        return EngineTestToken(first ? address(engine.token0()) : address(engine.token1())).balanceOf(who);
    }

    function _claimFee(address who, bool first) internal returns (uint256 amount) {
        uint256 before = _feeBalance(who, first);
        vm.prank(who); amount = opening.claimTradingFees(first);
        assertEq(_feeBalance(who, first) - before, amount);
    }

    function test_lock_fees_go_only_to_community_and_survive_exit() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 2_000e6); _swap(trader, false, 20_000e18);
        (uint256 fee0, uint256 fee1) = engine.harvest();
        assertEq(fee0, 0); assertEq(fee1, 0, "locked fees excluded from engine NAV");
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(shares, alice, 0, 0);
        assertGt(_claimFee(alice, true), 0);
        assertGt(_claimFee(alice, false), 0);
        vm.prank(team);
        vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimTradingFees(true);
    }

    function test_delayed_claim_matches_early_claim() public {
        _openWith(20_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 2_000e6); _swap(trader, false, 20_000e18);
        uint256 a = _claimFee(alice, true);
        vm.prank(bob); opening.claim();
        assertApproxEqAbs(_claimFee(bob, true), a, 1);
    }

    function test_repeated_claims_preserve_fractional_fees_like_a_delayed_claim() public {
        _openWith(20_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        uint256 early;
        for (uint256 i; i < 8; ++i) {
            _swap(trader, true, 1_000e6 + i);
            early += _claimFee(alice, quoteFirst());
        }
        vm.prank(bob); opening.claim();
        assertEq(_claimFee(bob, quoteFirst()), early);
    }

    function test_opening_contracts_fit_eip170() public view {
        assertLe(address(opening).code.length, 24576);
        assertLe(address(hook).code.length, 24576);
        assertLe(vm.getDeployedCode("MintwareOpeningMarketEngine.sol:MintwareOpeningMarketEngine").length, 24576);
    }

    function test_transfer_keeps_past_fees_with_sender_and_future_fees_with_holder() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 2_000e6);
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); engine.transfer(bob, shares);
        uint256 earned = _claimFee(alice, quoteFirst());
        assertGt(earned, 0);
        vm.prank(bob);
        vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimTradingFees(quoteFirst());
        _swap(trader, true, 2_000e6);
        assertGt(_claimFee(bob, quoteFirst()), 0);
    }

    function test_unlock_boundary_routes_old_fees_even_if_harvest_and_team_claim_are_late() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 2_000e6);
        vm.warp(opening.unlocksAt());
        // First post-lock swap freezes the pre-lock growth, without a keeper or boundary transaction.
        _swap(trader, true, 3_000e6);
        vm.prank(team); opening.claimTeam();
        (uint256 f0, uint256 f1) = engine.harvest();
        assertGt(quoteFirst() ? f0 : f1, 0, "post-lock fees remain in NAV for team too");
        uint256 preLock = _claimFee(alice, quoteFirst());
        assertApproxEqAbs(preLock, 20e6, 3, "only the first swap's 1% fee");
        _swap(trader, true, 1_000e6);
        (f0, f1) = engine.harvest();
        assertGt(quoteFirst() ? f0 : f1, 0);
        vm.prank(alice);
        vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimTradingFees(quoteFirst());
    }

    function test_later_add_gets_only_future_lock_fees() public {
        _openWith(40_000e6, 0);
        _swap(trader, true, 2_000e6);
        vm.prank(carol); opening.add(4_000e6, type(uint256).max, 1);
        vm.prank(carol);
        vm.expectRevert(MintwareMarketOpening.NothingToClaim.selector); opening.claimTradingFees(quoteFirst());
        _swap(trader, true, 2_000e6);
        assertGt(_claimFee(carol, quoteFirst()), 0);
    }

    function testFuzz_fee_claim_order_and_conservation(uint256 buy, uint256 sell, bool bobFirst) public {
        buy = bound(buy, 1e6, 5_000e6);
        sell = bound(sell, 10e18, 50_000e18);
        _openWith(20_000e6, 20_000e6);
        vm.prank(alice); opening.claim();
        _swap(trader, true, buy); _swap(trader, false, sell);
        engine.harvest();
        uint256 escrow0 = pm.balanceOf(address(opening), key.currency0.toId());
        uint256 escrow1 = pm.balanceOf(address(opening), key.currency1.toId());
        vm.prank(bob); opening.claim();
        address first = bobFirst ? bob : alice;
        address second = bobFirst ? alice : bob;
        uint256 x0 = _claimFee(first, true);
        uint256 x1 = _claimFee(first, false);
        uint256 y0 = _claimFee(second, true);
        uint256 y1 = _claimFee(second, false);
        assertApproxEqAbs(x0, y0, 1);
        assertApproxEqAbs(x1, y1, 1);
        assertLe(x0 + y0, escrow0);
        assertLe(x1 + y1, escrow1);
        assertEq(escrow0 - x0 - y0, pm.balanceOf(address(opening), key.currency0.toId()));
        assertEq(escrow1 - x1 - y1, pm.balanceOf(address(opening), key.currency1.toId()));
    }

    function testFuzz_unlock_split_is_independent_of_team_claim_order(uint256 beforeBuy, uint256 afterBuy, bool teamFirst) public {
        beforeBuy = bound(beforeBuy, 1e6, 5_000e6);
        afterBuy = bound(afterBuy, 1e6, 5_000e6);
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        _swap(trader, true, beforeBuy);
        vm.warp(opening.unlocksAt());
        if (teamFirst) { vm.prank(team); opening.claimTeam(); }
        _swap(trader, true, afterBuy);
        if (!teamFirst) { vm.prank(team); opening.claimTeam(); }
        (uint256 f0, uint256 f1) = engine.harvest();
        assertApproxEqAbs(quoteFirst() ? f0 : f1, afterBuy / 100, 3);
        assertApproxEqAbs(_claimFee(alice, quoteFirst()), beforeBuy / 100, 3);
    }

    function test_funded_fee_legs_and_full_exit_do_not_depend_on_other_token_or_mark() public {
        _openWith(40_000e6, 0);
        vm.prank(alice); opening.claim();
        _swap(trader, true, 2_000e6); _swap(trader, false, 20_000e18);
        engine.harvest();
        vm.mockCallRevert(address(tok), abi.encodeWithSelector(tok.transfer.selector), "frozen");
        vm.prank(alice);
        vm.expectRevert(); opening.claimTradingFees(!quoteFirst());
        assertGt(_claimFee(alice, quoteFirst()), 0, "healthy fee leg survives frozen token");
        vm.clearMockedCalls();
        vm.mockCallRevert(address(hook), abi.encodeWithSelector(hook.latestMark.selector), "no mark");
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice); engine.withdraw(shares, alice, 0, 0);
        assertEq(engine.balanceOf(alice), 0, "full exit needs no mark");
    }

    function test_guardian_cannot_pause_again_after_direct_engine_autoheal() public {
        _openWith(40_000e6, 0);
        opening.pauseEngine();
        vm.warp(block.timestamp + 1 days);
        engine.unpauseAfterTimeout();
        vm.expectRevert(); opening.pauseEngine();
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
        opening.pauseEngine(); // this test contract has one post-open pause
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
