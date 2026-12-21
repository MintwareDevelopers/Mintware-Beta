// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PermissionsAdapterFactory} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/PermissionsAdapterFactory.sol";
import {IPermissionsAdapter} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/interfaces/IPermissionsAdapter.sol";
import {IAllowlistChecker} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/interfaces/IAllowlistChecker.sol";
import {MintwareRwaAppraisalHook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {MintwareOwnedPoolMarketEngine} from "../../src/vaults/MintwareOwnedPoolMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";

/// @dev Test-only copy of DeployRwaOwnedPool.install: same verify/pin/init/bind path,
/// package parameters replace hard-coded config/caps; local CREATE2 replaces broadcast factory.
abstract contract AgenticLandInstallHarness is Test {
    using stdJson for string;
    string internal json;
    address public constant MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address public constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    struct Install {
        address owner; address guardian; address property; address checker;
        address factory; address adapter; address module;
        int24 appraisalTick; uint64 observedAt; bytes32 reportHash;
    }
    function packageConfig() internal view returns (MintwareRwaAppraisalHook.Config memory c) {
        c.coreBandTicks=uint24(json.readUint(".package.hookConfig.coreBandTicks"));
        c.specBandTicks=uint24(json.readUint(".package.hookConfig.specBandTicks"));
        c.maxStepTicks=uint24(json.readUint(".package.hookConfig.maxStepTicks"));
        c.minUpdateInterval=uint32(json.readUint(".package.hookConfig.minUpdateInterval"));
        c.maxAppraisalAge=uint32(json.readUint(".package.hookConfig.maxAppraisalAge"));
        c.coreFeePips=uint24(json.readUint(".package.hookConfig.coreFeePips"));
        c.specFeePips=uint24(json.readUint(".package.hookConfig.specFeePips"));
        c.maxDriftTicksPerDay=uint24(json.readUint(".package.hookConfig.maxDriftTicksPerDay"));
        c.oracleGraceSecs=uint32(json.readUint(".package.hookConfig.oracleGraceSecs"));
    }
    function isValidSignature(bytes32, bytes memory) external pure returns (bytes4) { return 0x1626ba7e; }
    function install(Install memory p) internal returns (MintwareOwnedPoolMarketEngine engine, MintwareRwaAppraisalHook hook) {
        require(p.reportHash == sha256(bytes(json.readString(".reportText")))
            && p.reportHash == json.readBytes32(".dossier.evidence[1].contentHash")
            && p.reportHash == json.readBytes32(".package.initialAppraisal.reportHash"), "published report hash");
        require(block.chainid == 84532 && MANAGER.code.length != 0 && USDC.code.length != 0, "Base Sepolia only");
        require(p.owner != address(0) && p.property != USDC && p.property.code.length != 0 && p.checker.code.length != 0, "issuer configuration");
        require(p.module.codehash == 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1, "lifecycle hash");
        require(p.appraisalTick % 60 == 0 && p.appraisalTick >= TickMath.MIN_TICK+600 && p.appraisalTick <= TickMath.MAX_TICK-600, "tick range/spacing");
        if (p.factory != address(0)) {
            address referenceFactory = vm.deployCode("PermissionsAdapterFactory.sol:PermissionsAdapterFactory",abi.encode(MANAGER));
            require(p.factory.codehash == referenceFactory.codehash,"official factory runtime");
        }
        require(p.owner == address(this), "test owner");
        PermissionsAdapterFactory factory = p.factory == address(0) ? new PermissionsAdapterFactory(MANAGER) : PermissionsAdapterFactory(p.factory);
        require(factory.POOL_MANAGER() == MANAGER, "factory manager");
        IPermissionsAdapter adapter = IPermissionsAdapter(p.adapter == address(0)
            ? factory.createPermissionsAdapter(IERC20(p.property),p.owner,IAllowlistChecker(p.checker)) : p.adapter);
        require(factory.permissionsAdapterOf(address(adapter)) == p.property && adapter.POOL_MANAGER() == MANAGER
            && address(adapter.PERMISSIONED_TOKEN()) == p.property && adapter.owner() == p.owner
            && address(adapter.allowListChecker()) == p.checker, "adapter binding");
        if (factory.verifiedPermissionsAdapterOf(address(adapter)) == address(0)) {
            // Issuer must permit this adapter's native custody before the seed transfer.
            require(IERC20(p.property).transfer(address(adapter),1), "verification seed");
            factory.verifyPermissionsAdapter(address(adapter));
        }
        require(factory.verifiedPermissionsAdapterOf(address(adapter)) == p.property, "verified mapping");
        MintwareRwaAppraisalHook.Config memory cfg = packageConfig();
        bytes memory args = abi.encode(IPoolManager(MANAGER),p.owner,p.guardian,cfg);
        bytes memory code = abi.encodePacked(vm.getCode("MintwareRwaAppraisalHook.sol:MintwareRwaAppraisalHook"),args);
        bytes32 hash = keccak256(code); bytes32 salt; address predicted;
        // Reuse the 85-byte CREATE2 preimage; only its salt changes between candidates.
        bytes memory buf = abi.encodePacked(bytes1(0xff), address(this), bytes32(0), hash);
        for (uint256 i; ; ++i) {
            salt=bytes32(i);
            assembly ("memory-safe") { mstore(add(buf, 53), i) }
            predicted=address(uint160(uint256(keccak256(buf))));
            if (uint160(predicted) & 0x3fff == 0x2ac0 && predicted.code.length == 0) break;
        }
        address created;
        assembly ("memory-safe") { created := create2(0,add(code,32),mload(code),salt) }
        require(created == predicted, "CREATE2 deployment");
        hook = MintwareRwaAppraisalHook(predicted);
        PoolKey memory key = address(adapter)<USDC
            ? PoolKey(Currency.wrap(address(adapter)),Currency.wrap(USDC),0x800000,60,IHooks(hook))
            : PoolKey(Currency.wrap(USDC),Currency.wrap(address(adapter)),0x800000,60,IHooks(hook));
        hook.pinPoolKey(key,factory,USDC);
        hook.setPriceSource(MintwareRwaAppraisalHook.PriceSource.SignedAppraisal, address(this));
        hook.initAppraisal(p.appraisalTick,p.observedAt,p.reportHash,p.observedAt+cfg.maxAppraisalAge,p.observedAt,"");
        IPoolManager(MANAGER).initialize(key,TickMath.getSqrtPriceAtTick(p.appraisalTick));
        MintwareMarketEngineCore.MarketConfig memory c = MintwareMarketEngineCore.MarketConfig(MANAGER,key,USDC,address(hook),p.module,address(new MintwareMarketPolicy(p.owner)),p.owner,
            p.appraisalTick-600,p.appraisalTick+600,cfg.maxAppraisalAge,
            uint16(json.readUint(".package.caps.maxSpotMarkDeviationBps")),
            vm.parseUint(json.readString(".package.caps.minimumInitialContribution")),
            vm.parseUint(json.readString(".package.caps.principalCap")),
            uint16(json.readUint(".package.caps.maxPositionBps")),120,600,1 hours);
        engine = new MintwareOwnedPoolMarketEngine(c);
        hook.setVault(address(engine));
        MintwareIdleYieldAdapter a = new MintwareIdleYieldAdapter(address(engine.token0()),address(engine),p.owner,type(uint256).max);
        MintwareIdleYieldAdapter b = new MintwareIdleYieldAdapter(address(engine.token1()),address(engine),p.owner,type(uint256).max);
        engine.configureAdapters(address(a),address(b)); engine.setGuardian(p.guardian);
        adapter.updateAllowedWrapper(address(engine),true);
        require(!engine.activated() && hook.vault() == address(engine), "inactive binding");

    }
}
