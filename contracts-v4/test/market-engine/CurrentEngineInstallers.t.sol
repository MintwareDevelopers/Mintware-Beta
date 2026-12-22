// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {DeployMarketEngine} from "../../script/DeployMarketEngine.s.sol";
import {LaunchLendingMarket} from "../../script/LaunchLendingMarket.s.sol";
import {DeployRwaOwnedPool} from "../../script/DeployRwaOwnedPool.s.sol";
import {RedeployCurrentEngine} from "../../script/RedeployCurrentEngine.s.sol";
import {RedeployCurrentRwa} from "../../script/RedeployCurrentRwa.s.sol";

/// Module validation must happen before even reading signing/issuer/funding inputs or recording a step.
contract CurrentEngineInstallersTest is Test {
    function setUp() public {
        vm.chainId(84532);
        vm.setEnv("MARKET_KEYLESS", "true");
    }

    function _reject(address module) internal {
        vm.setEnv("MARKET_LIFECYCLE_MODULE", vm.toString(module));
        DeployMarketEngine generic = DeployMarketEngine(deployCode("DeployMarketEngine.s.sol:DeployMarketEngine"));
        LaunchLendingMarket lending = LaunchLendingMarket(deployCode("LaunchLendingMarket.s.sol:LaunchLendingMarket"));
        DeployRwaOwnedPool rwa = DeployRwaOwnedPool(deployCode("DeployRwaOwnedPool.s.sol:DeployRwaOwnedPool"));
        RedeployCurrentEngine current = RedeployCurrentEngine(deployCode("RedeployCurrentEngine.s.sol:RedeployCurrentEngine"));
        RedeployCurrentRwa currentRwa = RedeployCurrentRwa(deployCode("RedeployCurrentRwa.s.sol:RedeployCurrentRwa"));
        vm.expectRevert(bytes("lifecycle module hash")); generic.run();
        vm.expectRevert(bytes("lifecycle module hash")); lending.run();
        DeployRwaOwnedPool.Install memory p; p.module = module;
        vm.expectRevert(bytes("lifecycle hash")); rwa.install(p);
        vm.expectRevert(bytes("lifecycle module hash")); current.run();
        vm.expectRevert(bytes("lifecycle hash")); currentRwa.run();
    }

    function test_keylessPathReachesConfigurationChecksWithoutAKey() public {
        address module = deployCode("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule");
        assertEq(module.codehash, 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1);
        vm.setEnv("MARKET_LIFECYCLE_MODULE", vm.toString(module));
        vm.setEnv("DEPLOYER_PRIVATE_KEY", "not-a-key"); // never parsed on the keyless path
        vm.setEnv("MARKET_POOL_MANAGER", "0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408");
        vm.setEnv("MARKET_TEST_ONLY", "true");
        vm.setEnv("MARKET_OWNER", vm.toString(makeAddr("owner")));
        vm.setEnv("MARKET_GUARDIAN", vm.toString(makeAddr("guardian")));
        vm.setEnv("MARKET_CURRENCY0", vm.toString(address(1)));
        vm.setEnv("MARKET_CURRENCY1", vm.toString(address(2)));
        vm.setEnv("MARKET_QUOTE_ASSET", vm.toString(address(1)));
        vm.setEnv("MARKET_NONQUOTE_MARK", vm.toString(address(3)));
        vm.setEnv("MARKET_CURRENCY0_ERC4626", vm.toString(address(0)));
        vm.setEnv("MARKET_CURRENCY1_ERC4626", vm.toString(address(0)));
        vm.setEnv("MARKET_TICK_SPACING", "60");
        vm.setEnv("MARKET_TICK_LOWER", "-600");
        vm.setEnv("MARKET_TICK_UPPER", "600");
        vm.setEnv("MARKET_POOL_FEE", "3000");
        vm.setEnv("MARKET_PRINCIPAL_CAP", "10000000000");
        vm.setEnv("MARKET_MIN_INITIAL_CONTRIBUTION", "1000000");
        vm.setEnv("MARKET_MAX_MARK_AGE", "31536000");
        vm.setEnv("MARKET_MAX_SPOT_MARK_DEVIATION_BPS", "500");
        vm.setEnv("MARKET_MAX_POSITION_BPS", "8000");
        vm.setEnv("MARKET_RECENTER_EDGE_TICKS", "120");
        vm.setEnv("MARKET_MAX_RECENTER_TICK_MOVE", "600");
        vm.setEnv("MARKET_RECENTER_COOLDOWN", "3600");
        DeployMarketEngine generic = DeployMarketEngine(deployCode("DeployMarketEngine.s.sol:DeployMarketEngine"));
        // No PoolManager/mark code exists locally: keyless simulation must preserve this check.
        vm.expectRevert(DeployMarketEngine.InvalidConfiguration.selector);
        generic.run();
    }

    function test_rejectsZeroModuleBeforeAnySteps() public { _reject(address(0)); }
    function test_rejectsMissingModuleCodeBeforeAnySteps() public { _reject(makeAddr("missing")); }
    function test_rejectsWrongModuleRuntimeBeforeAnySteps() public {
        address wrong = makeAddr("wrong"); vm.etch(wrong, hex"60006000f3"); _reject(wrong);
    }
    function testFuzz_rejectsWrongRuntime(bytes32 data) public {
        address wrong = makeAddr("wrong"); vm.etch(wrong, abi.encode(data)); _reject(wrong);
    }
}
