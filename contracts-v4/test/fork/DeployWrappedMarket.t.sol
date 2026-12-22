// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {Test} from "forge-std/Test.sol";
import {DeployTestRwaWrapper, TestRwaIssuerToken} from "../../script/agentic/DeployTestRwaWrapper.s.sol";
import {DeployWrappedMarket} from "../../script/agentic/DeployWrappedMarket.s.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {MintwareOwnedPoolMarketEngine} from "../../src/vaults/MintwareOwnedPoolMarketEngine.sol";
import {MintwareRwaAppraisalHook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {OwnedIssuerToken, IssuerAllowlist} from "../rwa/OwnedPoolFixtures.sol";
import {PermissionFlags} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/libraries/PermissionFlags.sol";

contract DeployWrappedMarketTest is Test {
    function isValidSignature(bytes32, bytes memory) external pure returns (bytes4) { return 0x1626ba7e; }
    address constant OWNER = 0x9c646C48a302f4725450669f1218d3FDb3e933AD;
    address constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    address constant MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address holder = address(0x6060);
    function testWrappedMarketJourney() public {
        string memory rpc = vm.envOr("T60_LOCAL_RPC",string(""));
        if (bytes(rpc).length > 0) vm.createSelectFork(rpc);
        require(block.chainid == 31337,"local anvil only");
        vm.warp(10 days);
        deployCodeTo("PoolManager.sol:PoolManager",abi.encode(OWNER),MANAGER);
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken",abi.encode(uint8(6),false),USDC);
        vm.setEnv("TEST_WRAPPER_BROADCAST","false");
        vm.setEnv("WRAPPED_MARKET_BROADCAST","false");
        vm.setEnv("TEST_WRAPPER_HOLDER",vm.toString(OWNER));
        (TestRwaIssuerToken underlying,MintwareRwaWrapper wrapper) = new DeployTestRwaWrapper().run();
        vm.warp(vm.getBlockTimestamp()+48 hours);
        vm.startPrank(OWNER);
        wrapper.confirmAddition(OWNER);
        underlying.issue(OWNER,100e6);
        underlying.approve(address(wrapper),100e6);
        wrapper.deposit(100e6,OWNER);
        wrapper.transfer(holder,20e6);
        vm.stopPrank();
        OwnedIssuerToken(USDC).mint(OWNER,100e6);
        OwnedIssuerToken(USDC).mint(holder,20e6);
        IssuerAllowlist checker = new IssuerAllowlist();
        checker.set(OWNER,address(wrapper),PermissionFlags.ALL_ALLOWED);
        checker.set(holder,address(wrapper),PermissionFlags.ALL_ALLOWED);
        address module = deployCode("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule");
        vm.setEnv("RWA_APPRAISER",vm.toString(address(this)));
        vm.setEnv("RWA_APPRAISAL_VALID_UNTIL",vm.toString(vm.getBlockTimestamp()+30 days));
        vm.setEnv("RWA_APPRAISAL_NONCE","0");
        vm.setEnv("RWA_APPRAISAL_SIGNATURE","0x");
        DeployWrappedMarket installer = new DeployWrappedMarket();
        (MintwareOwnedPoolMarketEngine engine,MintwareRwaAppraisalHook hook) = installer.install(
            DeployWrappedMarket.Install(OWNER,OWNER,address(wrapper),address(checker),address(0),address(0),module,0,
                uint64(vm.getBlockTimestamp()),keccak256("initial synthetic wX report")));
        checker.set(address(engine),address(wrapper),PermissionFlags.ALL_ALLOWED);
        installer.seed(engine,hook,address(wrapper),OWNER);
        assertGt(engine.positionLiquidity(),0);
        // T45's CLI signer/intake verifies the document before providing these values.
        bytes32 report = vm.envOr("T60_REPORT_HASH",keccak256("unit-test report"));
        vm.warp(vm.getBlockTimestamp()+1 hours);
        int256 reportTick = vm.envOr("T60_REPORT_TICK",int256(0));
        uint256 reportAt = vm.envOr("T60_REPORT_OBSERVED_AT",vm.getBlockTimestamp());
        require(reportTick == 0 && reportAt == vm.getBlockTimestamp(),"signed synthetic valuation binding");
        vm.prank(OWNER); hook.postAppraisal(int24(reportTick),uint64(reportAt),report,uint64(reportAt+30 days),reportAt,"");
        (uint256 mark,) = hook.latestMark(); assertEq(mark,1e18);
        vm.startPrank(holder);
        wrapper.approve(address(engine),10e6); OwnedIssuerToken(USDC).approve(address(engine),10e6);
        uint256 shares = engine.deposit(10e6,10e6,1);
        assertGt(shares,0);
        (uint256 burned,uint256 out0,uint256 out1) = engine.withdraw(shares,holder,9e6,9e6);
        vm.stopPrank();
        assertEq(burned,shares); assertEq(engine.balanceOf(holder),0);
        assertGe(out0,9e6); assertGe(out1,9e6);
        assertGe(wrapper.balanceOf(holder),19e6);
        assertEq(wrapper.totalPendingShares(),0); // in kind wX; no underlying redemption requested
        vm.chainId(8453);
        vm.expectRevert("Base Sepolia only");
        installer.install(DeployWrappedMarket.Install(OWNER,OWNER,address(wrapper),address(checker),address(0),address(0),module,0,uint64(vm.getBlockTimestamp()),report));
    }
}
