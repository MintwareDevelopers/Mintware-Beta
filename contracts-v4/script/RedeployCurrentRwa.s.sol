// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {DeployRwaOwnedPool} from "./DeployRwaOwnedPool.s.sol";
import {OwnedIssuerToken, IssuerAllowlist} from "../test/rwa/OwnedPoolFixtures.sol";
import {PermissionFlag} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/libraries/PermissionFlags.sol";
import {PermissionsAdapterFactory} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/PermissionsAdapterFactory.sol";
import {MintwareOwnedPoolMarketEngine} from "../src/vaults/MintwareOwnedPoolMarketEngine.sol";
import {MintwareRwaAppraisalHook} from "../src/rwa/MintwareRwaAppraisalHook.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {console2} from "forge-std/Script.sol";

/// @notice Complete new fictional RWA install, with the existing test fixture/permissions economics.
///         First simulate RWA_PREPARE_ONLY to obtain the hook/price; then replay with its Privy appraisal.
contract RedeployCurrentRwa is DeployRwaOwnedPool {
    function run() external override {
        address module = vm.envAddress("MARKET_LIFECYCLE_MODULE");
        require(module.codehash == 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1, "lifecycle hash");
        require(block.chainid == 84532 && MANAGER.code.length > 0 && USDC.code.length > 0, "Base Sepolia only");
        address owner = vm.envAddress("RWA_OWNER");
        address guardian = vm.envAddress("RWA_GUARDIAN");
        require(vm.envAddress("RWA_PROTOCOL_OWNER") != address(0), "protocol owner required");
        require(owner != address(0) && guardian != address(0) && owner != guardian, "separate owner and guardian");
        require(vm.envAddress("RWA_APPRAISER") == guardian, "testnet appraiser seat");
        require(vm.envOr("RWA_PRICE_ORACLE", address(0)) == address(0), "signed appraisal required");
        uint256 observation = vm.envUint("RWA_OBSERVED_AT");
        require(observation <= type(uint64).max, "observation range");
        vm.startBroadcast(owner);
        OwnedIssuerToken property = new OwnedIssuerToken(18, true);
        IssuerAllowlist checker = new IssuerAllowlist();
        PermissionsAdapterFactory factory = new PermissionsAdapterFactory(MANAGER);
        address adapter = vm.computeCreateAddress(address(factory), 1);
        int24 tick = adapter < USDC ? int24(-230280) : int24(230280);
        property.setEligible(owner, true);
        property.setEligible(adapter, true);
        property.mint(owner, 1_000_000e18);
        checker.set(owner, address(property), PermissionFlag.wrap(0xffff));
        vm.stopBroadcast();
        console2.log("property", address(property)); console2.log("checker", address(checker));
        console2.log("factory", address(factory)); console2.log("permissions_adapter", adapter);
        console2.log("appraisal_tick", int256(tick));
        bool prepareOnly = vm.envBool("RWA_PREPARE_ONLY");
        (MintwareOwnedPoolMarketEngine engine, MintwareRwaAppraisalHook hook) = _install(Install(
            owner, guardian, address(property), address(checker), address(factory), address(0), module,
            tick, uint64(observation), vm.envBytes32("RWA_REPORT_HASH")
        ), prepareOnly);
        if (prepareOnly) { console2.log("PREPARE_OK"); return; }
        require(address(hook) == vm.envAddress("RWA_EXPECTED_HOOK"), "signed hook prediction changed");
        vm.startBroadcast(owner);
        property.setEligible(address(engine), true);
        property.setEligible(address(engine.adapter0()), true);
        property.setEligible(address(engine.adapter1()), true);
        checker.set(address(engine), address(property), PermissionFlag.wrap(0x0002));
        engine.activate();
        require(property.approve(address(engine), 50e18), "property approval");
        require(IERC20(USDC).approve(address(engine), 500_000), "USDC approval");
        bool quoteFirst = address(engine.token0()) == USDC;
        engine.deposit(quoteFirst ? 500_000 : 50e18, quoteFirst ? 50e18 : 500_000, 1);
        engine.deployLiquidity(engine.adapter0().totalAssets(), engine.adapter1().totalAssets(), false, 0, 0, 0, 1);
        vm.stopBroadcast();
        require(engine.activated() && engine.totalSupply() > 0 && engine.positionLiquidity() > 0, "RWA seed verification");
        console2.log("total_supply", engine.totalSupply());
        console2.log("LAUNCH_OK");
    }
}
