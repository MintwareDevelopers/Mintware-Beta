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

/// @notice Installs one market opening on Base Sepolia: token (optional example), opening, hook, team commit,
///         engine, idle adapters, engine binding. After this the opening is ready for pairing.
/// @dev Base Sepolia only. Unsigned simulation unless an operator separately elects to broadcast, with the
///      owner seat signing. When the team is the owner seat (the testnet example) everything runs in one go.
///      When the team is the issuer's own wallet, only the team may commit its tokens, so the install splits:
///      OPENING_STAGE=start (opening + hook), the team commits from its own wallet, then OPENING_STAGE=finish with
///      OPENING_ADDRESS, OPENING_ADAPTER0 and OPENING_ADAPTER1 (engine, adapter binding). Rehearsed by
///      `contracts-v4/test/fork/MarketOpeningBaseSepoliaFork.t.sol`.
contract DeployMarketOpening is Script {
    address public constant MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address public constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    bytes32 public constant MODULE_HASH = 0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1;

    struct Install {
        address owner;          // admin: binds the hook and engine; never holds the team's tokens or shares
        address team;           // the issuer's wallet: commits the tokens, gets them back or its locked share
        address guardian;
        address module;         // explicitly selected current-source lifecycle module
        address token;          // zero: deploy the example token to the team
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
        string memory stage = vm.envOr("OPENING_STAGE", string("all"));
        if (keccak256(bytes(stage)) == keccak256("finish")) {
            Installed memory r = finish(
                MintwareMarketOpening(vm.envAddress("OPENING_ADDRESS")), vm.envAddress("OPENING_OWNER"),
                vm.envAddress("OPENING_GUARDIAN"), vm.envAddress("OPENING_LIFECYCLE_MODULE"),
                vm.envAddress("OPENING_ADAPTER0"), vm.envAddress("OPENING_ADAPTER1")
            );
            _logInstalled(r);
            console2.log("LAUNCH_OK");
            return;
        }
        int256 tick = vm.envInt("OPENING_TICK_QUOTE_FIRST");
        require(tick > TickMath.MIN_TICK && tick < TickMath.MAX_TICK, "tick range");
        address owner = vm.envAddress("OPENING_OWNER");
        Install memory p = Install(
            owner, vm.envOr("OPENING_TEAM", owner), vm.envAddress("OPENING_GUARDIAN"), vm.envAddress("OPENING_LIFECYCLE_MODULE"), vm.envOr("OPENING_TOKEN", address(0)),
            vm.envUint("OPENING_TEAM_TOKENS"), int24(tick), vm.envUint("OPENING_MIN_FILL"),
            vm.envUint("OPENING_WALLET_CAP"), uint64(vm.envUint("OPENING_WINDOW_SECONDS")),
            uint64(vm.envUint("OPENING_LOCK_SECONDS"))
        );
        if (keccak256(bytes(stage)) == keccak256("start")) {
            Installed memory r = start(p);
            console2.log("token", r.token);
            console2.log("opening", address(r.opening));
            console2.log("hook", address(r.hook));
            console2.log("idle0", r.adapter0);
            console2.log("idle1", r.adapter1);
            console2.log("stage awaiting_team_commit");
        } else {
            _logInstalled(install(p));
        }
        console2.log("LAUNCH_OK");
    }

    /// Everything in one go. Only for a team that is the owner seat, which can commit in the same broadcast.
    function install(Install memory p) public returns (Installed memory r) {
        require(p.team == p.owner, "team signs its own commit: use start, then finish");
        r = start(p);
        vm.startBroadcast(p.owner);
        IERC20(r.token).approve(address(r.opening), p.teamTokens);
        r.opening.commit();
        vm.stopBroadcast();
        r = finish(r.opening, p.owner, p.guardian, p.module, r.adapter0, r.adapter1);
    }

    /// The token (an example one, minted to the team, if none is given), the two idle adapters (vault not yet set;
    /// the opening pins their code hashes), the opening and its hook.
    function start(Install memory p) public returns (Installed memory r) {
        require(block.chainid == 84532 && MANAGER.code.length != 0 && USDC.code.length != 0, "Base Sepolia only");
        require(p.module.codehash == MODULE_HASH, "lifecycle module hash");
        require(p.owner != address(0) && p.team != address(0) && p.guardian != address(0) && p.teamTokens != 0, "configuration");

        vm.startBroadcast(p.owner);
        r.token = p.token == address(0)
            ? address(new OpeningTestToken(vm.envOr("OPENING_TOKEN_NAME", string("Northfield Solar (test)")), vm.envOr("OPENING_TOKEN_SYMBOL", string("NFS")), p.team, p.teamTokens))
            : p.token;
        int24 tick = USDC < r.token ? p.tickQuoteFirst : -p.tickQuoteFirst;
        (address token0, address token1) = USDC < r.token ? (USDC, r.token) : (r.token, USDC);
        r.adapter0 = address(new MintwareIdleYieldAdapter(token0, address(0), p.owner, type(uint256).max));
        r.adapter1 = address(new MintwareIdleYieldAdapter(token1, address(0), p.owner, type(uint256).max));
        bytes32[] memory adapterHashes = new bytes32[](2);
        adapterHashes[0] = r.adapter0.codehash;
        adapterHashes[1] = r.adapter1.codehash;
        r.opening = new MintwareMarketOpening(MintwareMarketOpening.Terms({
            poolManager: MANAGER, token: r.token, quote: USDC, team: p.team, admin: p.owner,
            sqrtPriceX96: TickMath.getSqrtPriceAtTick(tick), teamTokens: p.teamTokens, minFill: p.minFill,
            walletCap: p.walletCap, closesAt: uint64(block.timestamp) + p.windowSeconds, lockSeconds: p.lockSeconds,
            adapterCodehashes: adapterHashes
        }));
        r.hook = _deployHook(address(r.opening));
        r.opening.setHook(r.hook);
        vm.stopBroadcast();
    }

    /// After the team has committed: the engine, pointing start's idle adapters at it, and the binding that opens
    /// pairing.
    function finish(
        MintwareMarketOpening opening,
        address owner,
        address guardian,
        address module,
        address adapter0,
        address adapter1
    ) public returns (Installed memory r) {
        require(block.chainid == 84532 && module.codehash == MODULE_HASH, "Base Sepolia only");
        require(opening.admin() == owner, "not this opening's admin");
        require(opening.phase() == MintwareMarketOpening.Phase.Committed, "the team hasn't committed its tokens yet");
        r.opening = opening;
        r.token = opening.token();
        r.hook = MintwareOpeningHook(address(opening.poolKey().hooks));
        r.adapter0 = adapter0;
        r.adapter1 = adapter1;

        vm.startBroadcast(owner);
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = MANAGER;
        c.poolKey = opening.poolKey();
        c.quoteAsset = USDC;
        c.nonQuoteMark = address(r.hook);
        c.lifecycleModule = module;
        c.policy = address(new MintwareMarketPolicy(owner));
        c.initialOwner = address(opening);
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
        MintwareIdleYieldAdapter(adapter0).setVault(address(r.engine));
        MintwareIdleYieldAdapter(adapter1).setVault(address(r.engine));
        opening.setEngine(r.engine, adapter0, adapter1, guardian);
        vm.stopBroadcast();

        require(opening.phase() == MintwareMarketOpening.Phase.Pairing, "ready for pairing");
    }

    // "key value" log lines are read by scripts/ops/launch-market-opening.mjs.
    function _logInstalled(Installed memory r) private view {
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
