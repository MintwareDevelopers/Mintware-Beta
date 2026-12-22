// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Script, console2} from "forge-std/Script.sol";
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

/// @notice T60: existing RWA owned-pool recipe, wX uses signed underlying appraisals.
/// @dev Separate from the hookless installer because adapter verification and hook pin/init/bind precede activation.
contract DeployWrappedMarket is Script {
    address public constant MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address public constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    struct Install {
        address owner; address guardian; address property; address checker;
        address factory; address adapter; address module;
        int24 appraisalTick; uint64 observedAt; bytes32 reportHash;
    }
    function run() external returns (MintwareOwnedPoolMarketEngine engine, MintwareRwaAppraisalHook hook) {
        require(block.chainid == 84532 || block.chainid == 31337,"Base Sepolia only");
        // The shell loader reads the committed record; no arbitrary wrapper override on public runs.
        address wrapper = vm.envAddress("WRAPPED_MARKET_WRAPPER");
        require(wrapper.code.length != 0, "wrapper missing");
        require(IERC20Metadata(wrapper).decimals() == 6, "T57 precision");
        address owner = vm.envAddress("WRAPPED_MARKET_OWNER");
        require(MintwareRwaWrapper(wrapper).issuer() == owner, "T57 issuer binding");
        int256 tick = vm.envInt("WRAPPED_MARKET_TICK");
        require(tick >= TickMath.MIN_TICK+600 && tick <= TickMath.MAX_TICK-600 && tick % 60 == 0, "tick bounds");
        uint256 observed = vm.envUint("WRAPPED_MARKET_OBSERVED_AT");
        require(observed > 0 && observed <= block.timestamp && block.timestamp-observed < 30 days, "dated valuation required");
        (engine, hook) = install(Install(owner,owner,wrapper,vm.envAddress("WRAPPED_MARKET_CHECKER"),
            vm.envOr("WRAPPED_MARKET_FACTORY",address(0)),address(0),vm.envAddress("MARKET_LIFECYCLE_MODULE"),
            int24(tick),uint64(observed),vm.envBytes32("WRAPPED_MARKET_REPORT_HASH")));
        seed(engine, hook, wrapper, owner);
    }
    function seed(MintwareOwnedPoolMarketEngine engine, MintwareRwaAppraisalHook hook, address wrapper, address owner) public {
        require(block.chainid == 84532 || block.chainid == 31337,"Base Sepolia only");
        require(MintwareRwaWrapper(wrapper).convertToAssets(1e6) == 1e6,"review impaired wrapper valuation");
        require(IERC20(wrapper).balanceOf(owner) >= 20e6 && IERC20(USDC).balanceOf(owner) >= 20e6,"faucet seed balances");
        start(owner);
        engine.activate();
        // Twenty test dollars plus twenty wX, never an unbounded wallet sweep.
        IERC20(wrapper).approve(address(engine),20e6);
        IERC20(USDC).approve(address(engine),20e6);
        engine.deposit(20e6,20e6,1);
        engine.deployLiquidity(10e6,10e6,false,0,0,0,1);
        vm.stopBroadcast();
        console2.log("wX TEST / USDC (testnet)",address(engine));
        console2.log("pool id"); console2.logBytes32(PoolId.unwrap(hook.expectedPoolId()));
        console2.log("engine runtime hash"); console2.logBytes32(address(engine).codehash);
    }
    function start(address owner) internal {
        if (vm.envOr("WRAPPED_MARKET_BROADCAST",false)) {
            require(block.chainid == 84532, "public broadcast: Base Sepolia only");
            uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
            require(vm.addr(key) == owner,"owner key required");
            vm.startBroadcast(key);
        } else vm.startBroadcast(owner);
    }
    function install(Install memory p) public returns (MintwareOwnedPoolMarketEngine engine, MintwareRwaAppraisalHook hook) {
        require((block.chainid == 84532 || block.chainid == 31337) && MANAGER.code.length != 0 && USDC.code.length != 0, "Base Sepolia only");
        require(p.owner != address(0) && p.property != USDC && p.property.code.length != 0 && p.checker.code.length != 0, "issuer configuration");
        require(p.module.codehash == 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1, "lifecycle hash");
        require(p.appraisalTick % 60 == 0 && p.appraisalTick >= TickMath.MIN_TICK+600 && p.appraisalTick <= TickMath.MAX_TICK-600, "tick range/spacing");
        if (p.factory != address(0)) {
            address referenceFactory = vm.deployCode("PermissionsAdapterFactory.sol:PermissionsAdapterFactory",abi.encode(MANAGER));
            require(p.factory.codehash == referenceFactory.codehash,"official factory runtime");
        }
        start(p.owner);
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
        MintwareRwaAppraisalHook.Config memory cfg = MintwareRwaAppraisalHook.Config(500,1500,1000,1 hours,30 days,3000,10000,2000,7 days);
        bytes memory args = abi.encode(IPoolManager(MANAGER),p.owner,p.guardian,cfg);
        bytes memory code = abi.encodePacked(vm.getCode("MintwareRwaAppraisalHook.sol:MintwareRwaAppraisalHook"),args);
        bytes32 hash = keccak256(code); bytes32 salt; address predicted;
        // One reused 85-byte buffer: allocating per iteration grows memory with the search length (MemoryOOG on forks).
        bytes memory buf = abi.encodePacked(bytes1(0xff),CREATE2_FACTORY,bytes32(0),hash);
        for (uint256 i; ; ++i) {
            salt=bytes32(i);
            assembly ("memory-safe") { mstore(add(buf, 53), i) }
            predicted=address(uint160(uint256(keccak256(buf))));
            if (uint160(predicted) & 0x3fff == 0x2ac0 && predicted.code.length == 0) break;
        }
        require(CREATE2_FACTORY.code.length != 0,"CREATE2 factory unavailable");
        (bool deployed,) = CREATE2_FACTORY.call(abi.encodePacked(salt,code));
        require(deployed && predicted.code.length != 0,"CREATE2 deployment");
        hook = MintwareRwaAppraisalHook(predicted);
        PoolKey memory key = address(adapter)<USDC
            ? PoolKey(Currency.wrap(address(adapter)),Currency.wrap(USDC),0x800000,60,IHooks(hook))
            : PoolKey(Currency.wrap(USDC),Currency.wrap(address(adapter)),0x800000,60,IHooks(hook));
        hook.pinPoolKey(key,factory,USDC);
        address oracle = vm.envOr("RWA_PRICE_ORACLE", address(0));
        if (oracle != address(0)) {
            hook.setPriceSource(MintwareRwaAppraisalHook.PriceSource.Oracle, oracle);
            hook.refreshOracle();
        } else {
            hook.setPriceSource(MintwareRwaAppraisalHook.PriceSource.SignedAppraisal, vm.envAddress("RWA_APPRAISER"));
            uint256 expiry = vm.envUint("RWA_APPRAISAL_VALID_UNTIL");
            require(expiry <= type(uint64).max, "expiry range");
            hook.initAppraisal(p.appraisalTick,p.observedAt,p.reportHash,uint64(expiry),
                vm.envUint("RWA_APPRAISAL_NONCE"),vm.envBytes("RWA_APPRAISAL_SIGNATURE"));
        }
        IPoolManager(MANAGER).initialize(key,TickMath.getSqrtPriceAtTick(p.appraisalTick));
        MintwareMarketEngineCore.MarketConfig memory c = MintwareMarketEngineCore.MarketConfig(MANAGER,key,USDC,address(hook),p.module,address(new MintwareMarketPolicy(p.owner)),p.owner,
            p.appraisalTick-600,p.appraisalTick+600,30 days,2500,1e6,10_000_000e6,8000,120,600,1 hours);
        engine = new MintwareOwnedPoolMarketEngine(c);
        hook.setVault(address(engine));
        MintwareIdleYieldAdapter a = new MintwareIdleYieldAdapter(address(engine.token0()),address(engine),p.owner,type(uint256).max);
        MintwareIdleYieldAdapter b = new MintwareIdleYieldAdapter(address(engine.token1()),address(engine),p.owner,type(uint256).max);
        engine.configureAdapters(address(a),address(b)); engine.setGuardian(p.guardian);
        adapter.updateAllowedWrapper(address(engine),true);
        require(!engine.activated() && hook.vault() == address(engine), "inactive binding");
        vm.stopBroadcast();
        console2.log("engine (inactive)",address(engine)); console2.log("hook",address(hook));
        console2.log("factory",address(factory)); console2.log("permissions adapter",address(adapter));
        console2.log("idle0",address(a)); console2.log("idle1",address(b));
        console2.log("Before activation: issuer custody and LP permissions; qualified contributors; trusted Universal Router and swap switch.");
    }
}
