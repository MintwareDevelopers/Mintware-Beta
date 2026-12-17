// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";

import {MintwareMarketEngine} from "../../src/vaults/MintwareMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {AaveV3YieldAdapter} from "../../src/vaults/AaveV3YieldAdapter.sol";
import {IPoolAddressesProvider} from "../../src/vaults/aave/IAaveV3.sol";
import {MWV4PositionMath} from "../../src/lib/MWV4PositionMath.sol";
import {EngineTestMark} from "../market-engine/MarketEngineTestMocks.sol";

interface IFaucetLike { function mint(address token, address to, uint256 amount) external returns (uint256); }
interface IOwnedToken { function owner() external view returns (address); }
interface IProviderAdmin { function getPoolConfigurator() external view returns (address); function getACLAdmin() external view returns (address); }
interface IConfiguratorPause { function setReservePause(address asset, bool paused) external; }

/// @notice Base Sepolia fork rehearsal: a WETH/USDC market whose idle money on BOTH sides is lent on the real
///         Aave v3 testnet deployment, using Aave's own freely mintable test USDC. Nothing is broadcast.
/// @dev Run: BASE_SEPOLIA_RPC_URL=... forge test --match-path '*MarketEngineAaveSepoliaFork*' -vv
contract MarketEngineAaveSepoliaForkTest is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    address internal constant MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address internal constant PROVIDER = 0xE4C23309117Aa30342BFaae6c95c6478e0A4Ad00;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant USDC = 0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f; // Aave's test USDC, not Circle's
    address internal constant A_WETH = 0x73a5bB60b0B0fc35710DDc0ea9c407031E31Bdbb;
    address internal constant A_USDC = 0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC;
    int24 internal constant START_TICK = -196260; // about $3,000 per WETH

    IPoolManager internal manager = IPoolManager(MANAGER);
    IERC20 internal weth = IERC20(WETH);
    IERC20 internal usdc = IERC20(USDC);
    AaveV3YieldAdapter internal wethAdapter;
    AaveV3YieldAdapter internal usdcAdapter;
    MintwareMarketEngine internal engine;
    EngineTestMark internal mark;
    PoolSwapTest internal swapper;
    PoolKey internal key;
    address internal alice = makeAddr("aave-alice");
    address internal bob = makeAddr("aave-bob");

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_SEPOLIA_RPC_URL is unset");
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 84532, "Base Sepolia");

        // The common 0.3% WETH/USDC pool already exists at a nonsense price, so ours uses its own fee.
        key = PoolKey(Currency.wrap(WETH), Currency.wrap(USDC), 2500, 60, IHooks(address(0)));
        (uint160 existing,,,) = manager.getSlot0(key.toId());
        assertEq(existing, 0, "this pool does not exist yet, so we would create it");
        uint160 start = TickMath.getSqrtPriceAtTick(START_TICK);
        manager.initialize(key, start);

        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        mark = new EngineTestMark(WETH, USDC);
        _refreshMark();
        MintwareMarketEngineCore.MarketConfig memory config;
        config.poolManager = MANAGER;
        config.poolKey = key;
        config.quoteAsset = USDC;
        config.nonQuoteMark = address(mark);
        config.lifecycleModule = address(module);
        config.policy = address(new MintwareMarketPolicy(address(this)));
        config.initialOwner = address(this);
        config.tickLower = START_TICK - 1200;
        config.tickUpper = START_TICK + 1200;
        config.maxMarkAge = 365 days;
        config.maxSpotMarkDeviationBps = 500;
        config.minInitialContribution = 1e6;
        config.principalCap = 1_000_000e6;
        config.maxPositionBps = 8000;
        config.recenterEdgeTicks = 120;
        config.maxRecenterTickMove = 600;
        config.recenterCooldown = 1 hours;
        engine = new MintwareMarketEngine(config);
        wethAdapter = new AaveV3YieldAdapter(IPoolAddressesProvider(PROVIDER), WETH, A_WETH, address(engine), address(this));
        usdcAdapter = new AaveV3YieldAdapter(IPoolAddressesProvider(PROVIDER), USDC, A_USDC, address(engine), address(this));
        engine.configureAdapters(address(wethAdapter), address(usdcAdapter));
        engine.activate();
        swapper = new PoolSwapTest(manager);
        _fund(alice);
        _fund(bob);
    }

    /// Anyone can make test dollars, they go straight to Aave, and time alone makes them grow.
    function test_fork_open_faucet_then_lending_pays_with_no_trading() public {
        _in(alice, 0, 5_000e6);
        assertEq(usdc.balanceOf(address(engine)), 0, "no dollars left sitting still");
        assertApproxEqAbs(IERC20(A_USDC).balanceOf(address(usdcAdapter)), 5_000e6, 2, "all of it is at Aave");
        uint256 nav = engine.totalNav();
        _later(365 days);
        uint256 earned = engine.totalNav() - nav;
        assertGt(earned, 0, "lending paid without a single trade");
        uint256 got = _outAll(alice);
        assertGt(got, 5_000e6, "she takes out more than she put in");
        emit log_named_decimal_uint("one year on $5,000 at today's test rate", earned, 6);
    }

    /// Both kinds of earnings at once, and everybody gets out.
    function test_fork_lending_and_trading_fees_together_then_everyone_exits() public {
        _in(alice, 1e18, 3_000e6);
        _in(bob, 1e18, 3_000e6);
        engine.deployLiquidity(0.8e18, 2_400e6, false, 0, 0, 0, 1);
        engine.allocateIdle(weth.balanceOf(address(engine)), usdc.balanceOf(address(engine)));
        uint256 lentBefore = usdcAdapter.totalAssets();
        _later(30 days);
        assertGt(usdcAdapter.totalAssets(), lentBefore, "the lent part grew");
        _swap(true, 0.01e18);
        _swap(false, 30e6);
        (uint256 f0, uint256 f1) = engine.harvest();
        assertGt(f0 + f1, 0, "trading fees arrived");
        _refreshMark();
        uint256 a = _outAll(alice);
        uint256 b = _outAll(bob);
        assertApproxEqRel(a, b, 1e14, "equal money in, equal money out");
        assertEq(engine.totalSupply(), 0, "nobody is left behind");
        assertLt(engine.totalNav(), 1e4, "no meaningful money is stranded");
    }

    /// Someone who arrives late can't take what was earned before them.
    function test_fork_latecomer_cannot_take_earlier_earnings() public {
        _in(alice, 0, 5_000e6);
        _later(365 days);
        uint256 nav = engine.totalNav();
        _in(bob, 0, 5_000e6);
        uint256 bobGot = _outAll(bob);
        assertLe(bobGot, 5_000e6, "in and straight out earns nothing");
        assertApproxEqAbs(bobGot, 5_000e6, 10, "and costs nothing");
        assertGe(engine.totalNav() + 1, nav, "alice keeps all of hers");
    }

    /// Lender has lent most of it out: get what's there now, keep the rest, finish later.
    function test_fork_lender_short_of_cash_pays_part_and_keeps_the_rest() public {
        _in(alice, 0, 5_000e6);
        _in(bob, 0, 5_000e6);
        uint256 real = usdc.balanceOf(A_USDC);
        deal(USDC, A_USDC, 1_000e6);
        uint256 bobWorth = _worth(bob);
        uint256 first = _outAll(alice);
        assertApproxEqAbs(first, 1_000e6, 5, "she gets what the lender has today");
        assertApproxEqAbs(_worth(alice), 4_000e6, 1e4, "the rest is still hers");
        assertGe(_worth(bob) + 5, bobWorth, "bob did not pay for it");
        deal(USDC, A_USDC, real);
        uint256 second = _outAll(alice);
        assertGe(first + second + 10, 5_000e6, "she is made whole once cash is back");
        assertGe(_outAll(bob) + 10, 5_000e6, "and so is bob");
    }

    /// Aave's own admin freezes the dollar: nobody loses anything, and it works again afterwards.
    function test_fork_lender_paused_keeps_claims_safe() public {
        _in(alice, 0, 5_000e6);
        uint256 shares = engine.balanceOf(alice);
        _pause(true);
        vm.prank(alice);
        try engine.withdraw(shares, alice, 0, 0) returns (uint256 burned, uint256, uint256 out1) {
            emit log_named_uint("paused exit returned without error, burned", burned);
            assertEq(out1, 0, "nothing could be paid");
            assertEq(burned, 0, "so nothing may be burned");
        } catch {
            emit log("paused exit refused");
        }
        assertEq(engine.balanceOf(alice), shares, "her share is untouched");
        _pause(false);
        assertGe(_outAll(alice) + 10, 5_000e6, "she gets it all afterwards");
    }

    /// A frozen dollar must not trap the money that's working in the pool for someone else's ETH.
    function test_fork_pause_while_money_is_also_in_the_pool() public {
        _in(alice, 1e18, 3_000e6);
        engine.deployLiquidity(0.8e18, 2_400e6, false, 0, 0, 0, 1);
        engine.allocateIdle(weth.balanceOf(address(engine)), usdc.balanceOf(address(engine)));
        uint256 whole = _worth(alice);
        _pause(true);
        uint256 first = _outAll(alice);
        emit log_named_decimal_uint("total worth", whole, 6);
        emit log_named_decimal_uint("paid while the lender is frozen", first, 6);
        assertGt(first, 0, "she can still take out most of it");
        assertApproxEqRel(first + _worth(alice), whole, 1e15, "paid plus kept adds up");
        _pause(false);
        uint256 rest = _outAll(alice);
        assertApproxEqRel(first + rest, whole, 1e15, "whole again afterwards");
    }

    /// The lender really loses money: shared evenly, first out gets no advantage.
    function test_fork_lender_loss_is_shared_evenly() public {
        _in(alice, 0, 5_000e6);
        _in(bob, 0, 5_000e6);
        uint256 half = usdcAdapter.totalAssets() / 2;
        vm.startPrank(address(usdcAdapter));
        IERC20(A_USDC).transfer(address(0xdead), half); // the market's claim on Aave halves
        vm.stopPrank();
        uint256 a = _outAll(alice);
        uint256 b = _outAll(bob);
        assertApproxEqAbs(a, 2_500e6, 10, "alice takes half the loss");
        assertApproxEqAbs(b, 2_500e6, 10, "bob takes the same half");
    }

    /// The lender can't even be read: nobody can exit at a guessed price. It waits, then works.
    function test_fork_unreadable_lender_blocks_exit_but_loses_nothing() public {
        _in(alice, 0, 5_000e6);
        uint256 shares = engine.balanceOf(alice);
        vm.mockCallRevert(A_USDC, abi.encodeWithSignature("balanceOf(address)", address(usdcAdapter)), "down");
        vm.prank(alice);
        vm.expectRevert();
        engine.withdraw(shares, alice, 0, 0);
        vm.clearMockedCalls();
        assertGe(_outAll(alice) + 10, 5_000e6);
    }

    /// What our "Get test dollars" button can rely on: 1,000 works, then that person waits.
    function test_fork_faucet_limits() public {
        IFaucetLike faucet = IFaucetLike(IOwnedToken(USDC).owner());
        address carol = makeAddr("aave-carol");
        uint256 most;
        for (uint256 size = 1_000e6; size <= 1_000_000_000e6; size *= 10) {
            uint256 snap = vm.snapshotState();
            try faucet.mint(USDC, carol, size) { vm.revertToState(snap); most = size; } catch { break; }
        }
        assertGe(most, 1_000e6, "the button's 1,000 is always allowed");
        emit log_named_decimal_uint("largest power of ten allowed at once", most, 6);
        faucet.mint(USDC, carol, 1_000e6);
        vm.expectRevert();
        faucet.mint(USDC, carol, 1_000e6);
        uint256 start = block.timestamp;
        uint256 waited;
        for (uint256 i = 1; i <= 48 && waited == 0; i++) {
            vm.warp(start + i * 1 hours + 1);
            try faucet.mint(USDC, carol, 1_000e6) { waited = i; } catch {}
        }
        emit log_named_uint("hours between uses (0 means over 48)", waited);
        assertEq(usdc.balanceOf(carol), waited == 0 ? 1_000e6 : 2_000e6);
    }

    // ── helpers ────────────────────────────────────────────────────────────────

    function _fund(address who) internal {
        IFaucetLike(IOwnedToken(USDC).owner()).mint(USDC, who, 10_000e6); // the real public faucet, no privileges
        vm.deal(who, 5 ether);
        vm.startPrank(who);
        (bool ok,) = WETH.call{value: 3 ether}("");
        assertTrue(ok);
        weth.approve(address(engine), type(uint256).max);
        usdc.approve(address(engine), type(uint256).max);
        vm.stopPrank();
    }

    function _in(address who, uint256 w, uint256 u) internal {
        vm.prank(who);
        engine.deposit(w, u, 1);
    }

    function _outAll(address who) internal returns (uint256 value) {
        uint256 w = weth.balanceOf(who);
        uint256 u = usdc.balanceOf(who);
        uint256 shares = engine.balanceOf(who);
        vm.prank(who);
        engine.withdraw(shares, who, 0, 0);
        value = _wethValue(weth.balanceOf(who) - w) + usdc.balanceOf(who) - u;
    }

    function _worth(address who) internal view returns (uint256) {
        return engine.totalNav() * engine.balanceOf(who) / engine.totalSupply();
    }

    function _later(uint256 time) internal {
        vm.warp(block.timestamp + time);
        vm.roll(block.number + time / 2);
        _refreshMark();
    }

    function _pause(bool on) internal {
        address configurator = IProviderAdmin(PROVIDER).getPoolConfigurator();
        vm.prank(IProviderAdmin(PROVIDER).getACLAdmin());
        IConfiguratorPause(configurator).setReservePause(USDC, on);
    }

    function _refreshMark() internal {
        mark.set(_wethValue(1e18) * 1e12, uint64(block.timestamp));
    }

    function _wethValue(uint256 amount) internal view returns (uint256) {
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(key.toId());
        return MWV4PositionMath.quoteValue(amount, sqrtPriceX96, false);
    }

    function _swap(bool zeroForOne, uint256 amountIn) internal {
        vm.deal(address(this), 1 ether);
        (bool ok,) = WETH.call{value: 0.5 ether}("");
        assertTrue(ok);
        // The faucet makes each person wait between uses, so ask only once.
        if (usdc.balanceOf(address(this)) == 0) IFaucetLike(IOwnedToken(USDC).owner()).mint(USDC, address(this), 1_000e6);
        weth.approve(address(swapper), type(uint256).max);
        usdc.approve(address(swapper), type(uint256).max);
        swapper.swap(
            key,
            SwapParams(zeroForOne, -int256(amountIn), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
    }
}
