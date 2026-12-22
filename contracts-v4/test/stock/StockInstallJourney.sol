// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {InstallStockTestnet} from "../../script/InstallStockTestnet.s.sol";
import {MintwareTestStockFeed as Feed} from "../../script/fixtures/MintwareTestStockFeed.sol";
import {MintwareMarketSessions as Sessions} from "../../src/vaults/MintwareMarketSessions.sol";
import {RobinhoodStockMarketMark as Mark} from "../../src/vaults/RobinhoodStockMarketMark.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

abstract contract StockInstallJourney is Test {
    address internal constant PROTOCOL = 0xC468aaAe817b3dB66e4E7D2B6274FD7Ab2f25Ec8;
    address internal constant MARKET = 0xAF8ED12857DFceEEec769c2e0035f7afbDF9d5ca;
    address internal constant GUARDIAN = 0x65398D823cB346aa4CCd4774223F96E303360bAC;
    InstallStockTestnet internal installer;
    InstallStockTestnet.Installed internal r;
    address internal stock;
    address internal quote;
    PoolSwapTest internal router;
    function _install() internal {
        installer = InstallStockTestnet(deployCode("InstallStockTestnet.s.sol:InstallStockTestnet"));
        // Fork/local fixture funding only, never an RPC transaction or an issuer action.
        deal(MARKET, 100 ether); deal(PROTOCOL, 100 ether);
        deal(stock, MARKET, 5e18); deal(quote, PROTOCOL, 2000e6);
        r = installer.install(InstallStockTestnet.Inputs(PROTOCOL, MARKET, GUARDIAN, stock, quote, address(0), 400e8, 5e18, 2000e6));
        router = new PoolSwapTest(IPoolManager(installer.MANAGER()));
        deal(stock,address(this),1e18); deal(quote,address(this),1000e6);
        IERC20(stock).approve(address(router),type(uint256).max);
        IERC20(quote).approve(address(router),type(uint256).max);
        IERC20(stock).approve(address(r.engine),type(uint256).max);
        IERC20(quote).approve(address(r.engine),type(uint256).max);
    }
    function _push() internal {
        vm.prank(MARKET); Feed(r.feed).pushPrice(400e8);
    }
    function _swap(bool expectMax) internal {
        bool stockFirst = stock < quote;
        vm.recordLogs();
        router.swap(r.key, SwapParams(stockFirst,-1e12,stockFirst ? TickMath.MIN_SQRT_PRICE+1 : TickMath.MAX_SQRT_PRICE-1), PoolSwapTest.TestSettings(false,false), "");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool saw;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == installer.MANAGER() && logs[i].topics[0] == keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)")) {
                (,,,,,uint24 fee) = abi.decode(logs[i].data,(int128,int128,uint160,uint128,int24,uint24));
                if (expectMax) assertEq(fee,50000);
                else assertLe(fee,50000);
                saw = true;
            }
        }
        assertTrue(saw,"real PoolManager swap event");
    }
    function _deposit() internal returns(uint256) {
        return stock < quote ? r.engine.deposit(1e12,400,1) : r.engine.deposit(400,1e12,1);
    }
    function _stage(uint256 effective) internal virtual;
    function _journey() internal {
        assertEq(r.engine.owner(),PROTOCOL); assertEq(r.hook.owner(),MARKET);
        assertEq(r.engine.guardian(),GUARDIAN); assertEq(r.hook.guardian(),GUARDIAN);
        assertEq(address(r.engine.lifecycleModule()),installer.MODULE());
        assertEq(r.engine.balanceOf(PROTOCOL),r.engine.totalSupply());
        // Advance from install into a known ordinary week after all 2026 closures.
        uint256 monday = 1799020800; // 2027-01-04 00:00 UTC
        uint256[4] memory times = [monday+2 hours,monday+10 hours,monday+15 hours,monday+5 days+15 hours];
        uint8[4] memory kinds = [uint8(2),1,0,3];
        for (uint256 i; i < 4; ++i) {
            vm.warp(times[i]); _push();
            assertEq(uint8(r.mark.session()),kinds[i]);
            _swap(false);
        }
        uint256 effective = vm.getBlockTimestamp()+2 hours;
        _stage(effective);
        assertTrue(r.mark.corporateActionPending());
        vm.expectRevert(); // PoolManager wraps the hook's bounded CorporateActionPending error.
        router.swap(r.key,SwapParams(stock < quote,-1e12,stock < quote ? TickMath.MIN_SQRT_PRICE+1 : TickMath.MAX_SQRT_PRICE-1),PoolSwapTest.TestSettings(false,false),"");
        vm.expectRevert(Mark.CorporateActionPending.selector); _deposit();
        vm.warp(effective+25 hours); // exact exclusive swap deadline, acknowledgment still missing
        _push();
        _swap(true);
        vm.expectRevert(Mark.CorporateActionPending.selector); _deposit();
        r.mark.acknowledgeCorporateAction();
        assertFalse(r.mark.corporateActionPending());
        assertGt(_deposit(),0);
        // Repeating owner price updates has not rescaled the token price by its multiplier.
        (uint256 price,) = r.mark.latestMark(); assertEq(price,400e18);
        // Seed LP remains fully redeemable with a stale feed and both guardian pauses.
        vm.warp(vm.getBlockTimestamp()+10 days);
        vm.startPrank(GUARDIAN); r.engine.pause(); r.hook.pauseTrading(); vm.stopPrank();
        uint256 shares = r.engine.balanceOf(PROTOCOL);
        vm.prank(PROTOCOL);
        (uint256 burned,uint256 a0,uint256 a1) = r.engine.withdraw(shares,PROTOCOL,1,1);
        assertEq(burned,shares); assertGt(a0,0); assertGt(a1,0);
    }
}
