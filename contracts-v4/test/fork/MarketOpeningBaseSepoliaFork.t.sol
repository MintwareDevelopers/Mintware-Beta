// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TestSwapRouter} from "../helpers/TestSwapRouter.sol";
import {DeployMarketOpening} from "../../script/DeployMarketOpening.s.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketOpening} from "../../src/opening/MintwareMarketOpening.sol";
import {MintwareOpeningMarketEngine} from "../../src/opening/MintwareOpeningMarketEngine.sol";

/// @notice Rehearsal of the real install script against a Base Sepolia fork: the real PoolManager, the real
///         Base Sepolia USDC, a current-source lifecycle module deployed locally on the fork. Nothing is broadcast. Self-skips without
///         BASE_SEPOLIA_RPC_URL.
contract MarketOpeningBaseSepoliaForkTest is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    address constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    IPoolManager constant PM = IPoolManager(0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408);

    DeployMarketOpening script;
    address module;
    TestSwapRouter swapRouter;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address trader = makeAddr("trader");
    address issuer = makeAddr("issuer");

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_SEPOLIA_RPC_URL is unset");
        vm.createSelectFork(rpc);
        script = new DeployMarketOpening();
        module = address(new MintwareMarketLifecycleModule());
        assertEq(module.codehash, script.MODULE_HASH(), "current source module pin");
        swapRouter = new TestSwapRouter(PM);
        address[4] memory people = [alice, bob, carol, trader];
        for (uint256 i; i < people.length; ++i) deal(USDC, people[i], 1_000e6);
    }

    /// The testnet example: 1,000 NFS at about $0.10, so about $100 can pair; opens at $20.
    function _example() internal view returns (DeployMarketOpening.Install memory p) {
        p = DeployMarketOpening.Install({
            owner: owner, team: owner, guardian: owner, module: module, token: address(0), teamTokens: 1_000e18, tickQuoteFirst: 299340,
            minFill: 20e6, walletCap: 50e6, windowSeconds: 3 days, lockSeconds: 90 days
        });
    }

    function _pair(DeployMarketOpening.Installed memory r, address who, uint256 amount) internal {
        vm.startPrank(who);
        IERC20(USDC).approve(address(r.opening), amount);
        r.opening.pair(amount);
        vm.stopPrank();
    }

    function test_rehearsal_full_journey() public {
        DeployMarketOpening.Installed memory r = script.install(_example());
        MintwareMarketOpening o = r.opening;
        MintwareOpeningMarketEngine e = r.engine;
        assertEq(address(e.lifecycleModule()), module, "explicit module installed");
        PoolKey memory key = o.poolKey();
        assertEq(uint8(o.phase()), uint8(MintwareMarketOpening.Phase.Pairing));
        assertApproxEqRel(o.cap(), 100e6, 0.01e18, "about $100 can pair");

        // Before open: no trading.
        vm.startPrank(trader);
        IERC20(USDC).approve(address(swapRouter), type(uint256).max);
        vm.expectRevert();
        swapRouter.swap(key, Currency.unwrap(key.currency0) == USDC, 1e6);
        vm.stopPrank();

        // Pair, close, open.
        _pair(r, alice, 30e6);
        _pair(r, bob, 20e6);
        vm.warp(o.closesAt());
        o.close();
        assertEq(uint8(o.phase()), uint8(MintwareMarketOpening.Phase.Opened), "opened");
        assertGt(e.positionLiquidity(), 0, "position deployed");
        assertApproxEqRel(IERC20(r.token).balanceOf(owner), 500e18, 0.02e18, "unused team tokens returned");

        // Trading works; fees come in.
        bool buyIsZeroForOne = Currency.unwrap(key.currency0) == USDC;
        vm.prank(trader); swapRouter.swap(key, buyIsZeroForOne, 5e6);
        uint256 got = IERC20(r.token).balanceOf(trader);
        assertGt(got, 0, "trader bought the token");
        vm.startPrank(trader);
        IERC20(r.token).approve(address(swapRouter), type(uint256).max);
        swapRouter.swap(key, !buyIsZeroForOne, got / 2);
        vm.stopPrank();
        (uint256 f0, uint256 f1) = e.harvest();
        assertEq(f0 + f1, 0, "locked fees excluded from team NAV");
        assertGt(PM.balanceOf(address(o), key.currency0.toId())
            + PM.balanceOf(address(o), key.currency1.toId()), 0, "fees escrowed for backers");

        // Backers claim and leave at once, in both tokens.
        vm.prank(alice); o.claim();
        vm.prank(bob); o.claim();
        uint256 bobShares = e.balanceOf(bob);
        vm.prank(bob);
        (, uint256 out0, uint256 out1) = e.withdraw(bobShares, bob, 0, 0);
        assertGt(out0, 0); assertGt(out1, 0);

        // Someone new adds in the pool's mix.
        vm.prank(trader); IERC20(r.token).approve(address(o), type(uint256).max);
        vm.startPrank(trader);
        IERC20(USDC).approve(address(o), type(uint256).max);
        (, uint256 added) = o.add(2e6, type(uint256).max, 1); // the trader holds about 22 NFS from its buy
        vm.stopPrank();
        assertEq(e.balanceOf(trader), added);

        // Team locked until the unlock, then released.
        vm.prank(owner);
        vm.expectRevert(MintwareMarketOpening.StillLocked.selector);
        o.claimTeam();
        vm.warp(o.unlocksAt());
        vm.prank(owner); o.claimTeam();
        assertEq(e.balanceOf(owner), o.teamShares());
    }

    function test_rehearsal_missed_target_refunds() public {
        DeployMarketOpening.Installed memory r = script.install(_example());
        _pair(r, alice, 10e6);
        vm.warp(r.opening.closesAt());
        r.opening.close();
        assertEq(uint8(r.opening.phase()), uint8(MintwareMarketOpening.Phase.Missed));
        vm.prank(alice); r.opening.claim();
        vm.prank(owner); r.opening.claimTeam();
        assertEq(IERC20(USDC).balanceOf(alice), 1_000e6, "backer refunded in full");
        assertEq(IERC20(r.token).balanceOf(owner), 1_000e18, "team refunded in full");
    }

    /// A real issuer: its own wallet is the team. Mintware installs and binds; only the issuer commits, and only the
    /// issuer gets its tokens back or its locked share. Mintware's seat never holds either.
    function test_rehearsal_issuer_is_the_team() public {
        DeployMarketOpening.Install memory p = _example();
        p.team = issuer;

        vm.expectRevert(bytes("team signs its own commit: use start, then finish"));
        script.install(p);

        DeployMarketOpening.Installed memory r = script.start(p);
        MintwareMarketOpening o = r.opening;
        assertEq(o.team(), issuer, "the issuer is the team");
        assertEq(o.admin(), owner, "Mintware only administers");
        assertEq(IERC20(r.token).balanceOf(issuer), 1_000e18, "example tokens minted to the issuer");
        assertEq(IERC20(r.token).balanceOf(owner), 0, "Mintware holds none");

        // Finishing before the issuer commits is refused; so is anyone else committing.
        vm.expectRevert(bytes("the team hasn't committed its tokens yet"));
        script.finish(o, owner, owner, module, r.adapter0, r.adapter1);
        vm.prank(owner);
        vm.expectRevert(MintwareMarketOpening.NotTeam.selector);
        o.commit();

        // The issuer commits from its own wallet; then Mintware binds the engine.
        vm.startPrank(issuer);
        IERC20(r.token).approve(address(o), 1_000e18);
        o.commit();
        vm.stopPrank();
        vm.expectRevert(bytes("not this opening's admin"));
        script.finish(o, issuer, issuer, module, r.adapter0, r.adapter1);
        r = script.finish(o, owner, owner, module, r.adapter0, r.adapter1);
        assertEq(uint8(o.phase()), uint8(MintwareMarketOpening.Phase.Pairing), "ready for pairing");

        // It opens; the issuer's share is locked, then released to the issuer and nobody else.
        _pair(r, alice, 30e6);
        vm.warp(o.closesAt());
        o.close();
        assertEq(uint8(o.phase()), uint8(MintwareMarketOpening.Phase.Opened));
        assertGt(IERC20(r.token).balanceOf(issuer), 0, "unused team tokens returned to the issuer");
        vm.warp(o.unlocksAt());
        vm.prank(owner);
        vm.expectRevert(MintwareMarketOpening.NotTeam.selector);
        o.claimTeam();
        vm.prank(issuer); o.claimTeam();
        assertEq(r.engine.balanceOf(issuer), o.teamShares(), "the issuer holds its share");
        assertEq(r.engine.balanceOf(owner), 0, "Mintware holds none");
    }
}
