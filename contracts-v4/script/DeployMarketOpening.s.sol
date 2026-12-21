// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MintwareMarketPolicy} from "../src/vaults/MintwareMarketPolicy.sol";
import {MintwareMarketEngineCore} from "../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareIdleYieldAdapter} from "../src/vaults/MintwareIdleYieldAdapter.sol";
import {MintwareMarketOpening} from "../src/opening/MintwareMarketOpening.sol";
import {MintwareOpeningHook} from "../src/opening/MintwareOpeningHook.sol";
import {MintwareOpeningMarketEngine} from "../src/opening/MintwareOpeningMarketEngine.sol";
import {OpeningTestToken} from "./lib/OpeningTestToken.sol";

/// @notice Installs one market opening on Base Sepolia: example token (optional), opening, hook, team commit,
///         engine, idle adapters, engine binding. After this the opening is ready for pairing.
/// @dev Base Sepolia only. Unsigned simulation unless an operator separately elects to broadcast, with the
///      owner seat signing (the testnet example uses one seat as admin and team). Rehearsed on a fork by
///      `contracts-v4/test/fork/MarketOpeningBaseSepoliaFork.t.sol`.
contract DeployMarketOpening is Script {
    address public constant MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address public constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    bytes32 public constant MODULE_HASH = 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1;

    struct Install {
        address owner;          // admin and team for the testnet example
        address guardian;
        address module;         // explicitly selected current-source lifecycle module
        address token;          // zero: deploy the example token to the owner
        uint256 teamTokens;
        int24 tickQuoteFirst;   // opening price as a tick when USDC sorts first; negated otherwise
        uint256 minFill;        // USDC raw units
        uint256 walletCap;      // USDC raw units
        uint64 windowSeconds;
        uint64 lockSeconds;
    }

    struct Installed {
        address token;
        MintwareMarketOpening opening;
        MintwareOpeningHook hook;
        MintwareOpeningMarketEngine engine;
        address adapter0;
        address adapter1;
    }

    function run() external virtual {
        int256 tick = vm.envInt("OPENING_TICK_QUOTE_FIRST");
        require(tick > TickMath.MIN_TICK && tick < TickMath.MAX_TICK, "tick range");
        install(Install(
            vm.envAddress("OPENING_OWNER"), vm.envAddress("OPENING_GUARDIAN"), vm.envAddress("OPENING_LIFECYCLE_MODULE"), vm.envOr("OPENING_TOKEN", address(0)),
            vm.envUint("OPENING_TEAM_TOKENS"), int24(tick), vm.envUint("OPENING_MIN_FILL"),
            vm.envUint("OPENING_WALLET_CAP"), uint64(vm.envUint("OPENING_WINDOW_SECONDS")),
            uint64(vm.envUint("OPENING_LOCK_SECONDS"))
        ));
        console2.log("LAUNCH_OK");
    }

    function install(Install memory p) public returns (Installed memory r) {
        require(block.chainid == 84532 && MANAGER.code.length != 0 && USDC.code.length != 0, "Base Sepolia only");
        require(p.module.codehash == MODULE_HASH, "lifecycle module hash");
        require(p.owner != address(0) && p.guardian != address(0) && p.teamTokens != 0, "configuration");

        vm.startBroadcast(p.owner);
        r.token = p.token == address(0)
            ? address(new OpeningTestToken("Northfield Solar (test)", "NFS", p.owner, p.teamTokens))
            : p.token;
        int24 tick = USDC < r.token ? p.tickQuoteFirst : -p.tickQuoteFirst;
        (address token0, address token1) = USDC < r.token ? (USDC, r.token) : (r.token, USDC);
        r.adapter0 = address(new MintwareIdleYieldAdapter(token0, address(0), p.owner, type(uint256).max));
        r.adapter1 = address(new MintwareIdleYieldAdapter(token1, address(0), p.owner, type(uint256).max));
        bytes32[] memory adapterHashes = new bytes32[](2);
        adapterHashes[0] = r.adapter0.codehash;
        adapterHashes[1] = r.adapter1.codehash;
        r.opening = new MintwareMarketOpening(MintwareMarketOpening.Terms({
            poolManager: MANAGER, token: r.token, quote: USDC, team: p.owner, admin: p.owner,
            sqrtPriceX96: TickMath.getSqrtPriceAtTick(tick), teamTokens: p.teamTokens, minFill: p.minFill,
            walletCap: p.walletCap, closesAt: uint64(block.timestamp) + p.windowSeconds, lockSeconds: p.lockSeconds,
            adapterCodehashes: adapterHashes
        }));
        r.hook = _deployHook(address(r.opening));
        r.opening.setHook(r.hook);
        IERC20(r.token).approve(address(r.opening), p.teamTokens);
        r.opening.commit();

        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = MANAGER;
        c.poolKey = r.opening.poolKey();
        c.quoteAsset = USDC;
        c.nonQuoteMark = address(r.hook);
        c.lifecycleModule = p.module;
        c.policy = address(new MintwareMarketPolicy(p.owner));
        c.initialOwner = address(r.opening);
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
        r.engine = new MintwareOpeningMarketEngine(c);
        MintwareIdleYieldAdapter(r.adapter0).setVault(address(r.engine));
        MintwareIdleYieldAdapter(r.adapter1).setVault(address(r.engine));
        r.opening.setEngine(r.engine, r.adapter0, r.adapter1, p.guardian);
        vm.stopBroadcast();

        require(r.opening.phase() == MintwareMarketOpening.Phase.Pairing, "ready for pairing");
        // "key value" log lines are read by scripts/ops/launch-market-opening.mjs.
        console2.log("token", r.token);
        console2.log("opening", address(r.opening));
        console2.log("hook", address(r.hook));
        console2.log("engine", address(r.engine));
        console2.log("idle0", r.adapter0);
        console2.log("idle1", r.adapter1);
        console2.log("cap_usdc_raw", r.opening.cap());
        console2.log("closes_at", uint256(r.opening.closesAt()));
    }

    /// Mine a CREATE2 salt for the hook's flags (initialization, liquidity fee routing and beforeSwap = 0x2f83).
    function _deployHook(address opening) private returns (MintwareOpeningHook) {
        bytes memory code = abi.encodePacked(type(MintwareOpeningHook).creationCode, abi.encode(MANAGER, opening));
        bytes32 hash = keccak256(code);
        bytes32 salt;
        address predicted;
        // Reuse the 85-byte CREATE2 preimage; only its salt changes between candidates.
        bytes memory buf = abi.encodePacked(bytes1(0xff), CREATE2_FACTORY, bytes32(0), hash);
        for (uint256 i; ; ++i) {
            salt = bytes32(i);
            assembly ("memory-safe") { mstore(add(buf, 53), i) }
            predicted = address(uint160(uint256(keccak256(buf))));
            if (uint160(predicted) & 0x3fff == 0x2f83 && predicted.code.length == 0) break;
        }
        require(CREATE2_FACTORY.code.length != 0, "CREATE2 factory unavailable");
        (bool ok,) = CREATE2_FACTORY.call(abi.encodePacked(salt, code));
        require(ok && predicted.code.length != 0, "hook deployment");
        return MintwareOpeningHook(predicted);
    }
}
