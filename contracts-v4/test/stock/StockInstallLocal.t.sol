// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {InstallStockTestnet} from "../../script/InstallStockTestnet.s.sol";
import {StockInstallJourney} from "./StockInstallJourney.sol";
import {StockToken, StockFeed} from "./StockFixtures.sol";
import {EngineTestToken} from "../market-engine/MarketEngineTestMocks.sol";

/// @dev Offline stand-in for the standard 0x4e59 CREATE2 proxy. Uses the same salt/initcode calldata.
contract StockInstallCreate2Fixture {
    fallback(bytes calldata data) external returns(bytes memory) {
        bytes32 salt = bytes32(data[:32]);
        bytes memory code = data[32:];
        address deployed;
        assembly ("memory-safe") { deployed := create2(0,add(code,32),mload(code),salt) }
        require(deployed != address(0),"create2");
        return abi.encodePacked(deployed);
    }
}
contract StockInstallLocalTest is StockInstallJourney {
    function setUp() public {
        vm.chainId(46630); vm.warp(1797865200); // Dec 21 2026 15:00 UTC
        deployCodeTo("PoolManager.sol:PoolManager",abi.encode(address(this)),0x8366a39CC670B4001A1121B8F6A443A643e40951);
        deployCodeTo("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule",0xc203D43999D84A317690C0507Fd4178cEE6e7424);
        vm.etch(0x4e59b44847b379578588920cA78FbF26c0B4956C,address(new StockInstallCreate2Fixture()).code);
        stock = address(new StockToken()); quote = address(new EngineTestToken("Test USDG","tUSDG",6));
        vm.setNonce(MARKET, 1); // nonce 0 is the pinned lifecycle module address
        _install();
    }
    function _inputs(address feed) internal view returns(InstallStockTestnet.Inputs memory) {
        return InstallStockTestnet.Inputs(PROTOCOL,MARKET,GUARDIAN,stock,quote,feed,400e8,5e18,2000e6);
    }
    function test_externalAggregatorPathNeedsNoTestFeedAPI() public {
        StockFeed externalFeed = new StockFeed();
        externalFeed.set(400e8,block.timestamp);
        deal(stock,MARKET,5e18); deal(quote,PROTOCOL,2000e6);
        InstallStockTestnet.Installed memory second = installer.install(_inputs(address(externalFeed)));
        assertEq(second.feed,address(externalFeed));
        (uint256 price,) = second.mark.latestMark(); assertEq(price,400e18);
        assertTrue(second.engine.activated()); assertGt(second.engine.positionLiquidity(),0);
    }
    function test_refusesNearHolidayAndExpiredCalendarBeforeAnyDeployment() public {
        deal(stock,MARKET,5e18); deal(quote,PROTOCOL,2000e6);
        vm.warp(1798048801); // less than 48 hours before Christmas Eve's early close
        vm.expectRevert("holiday requires 48h notice: retry after closure"); installer.install(_inputs(address(0)));
        vm.warp(1830297600);
        vm.expectRevert("calendar expired: publish next year"); installer.install(_inputs(address(0)));
    }
    function test_refusesWrongModuleAndInsufficientFaucetSeed() public {
        vm.expectRevert("RWA_ORACLE stock shortfall"); installer.install(_inputs(address(0)));
        vm.etch(installer.MODULE(),hex"6000");
        vm.expectRevert("lifecycle module hash"); installer.install(_inputs(address(0)));
    }
    function _stage(uint256 effective) internal override { StockToken(stock).stage(4e18,effective); }
    function test_fullInstallSessionsSplitAcknowledgmentAndExit() public { _journey(); }
}
