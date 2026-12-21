// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";

import {MWV4PositionEngine} from "../lib/MWV4PositionEngine.sol";
import {MWV4PositionMath} from "../lib/MWV4PositionMath.sol";
import {MWV4Settlement} from "../lib/MWV4Settlement.sol";

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MintwareMarketPolicy} from "./MintwareMarketPolicy.sol";
import {MWMarketValuation} from "../lib/MWMarketValuation.sol";
import {MintwareMarketRecoveryModule} from "./MintwareMarketRecoveryModule.sol";
import {MWAdapterYieldStorage} from "../lib/MWAdapterYieldStorage.sol";
import {MWAdapterCall} from "../lib/MWAdapterCall.sol";
import {IYieldAdapter} from "./IYieldAdapter.sol";
import {MWPauseDuration} from "../lib/MWPauseDuration.sol";
import {MWV4TickSpacing} from "../lib/MWV4TickSpacing.sol";
import {IMarketAssetMark} from "./IMarketAssetMark.sol";
import {IMarketAdapterBinding} from "./IMarketAdapterBinding.sol";

/// @dev Self-call bridges keep virtual price checks and fee accounting in the engine. The engine
/// fallback accepts these selectors only from itself; they are not public engine ABI entries.
interface IMarketLifecycleHost {
    function lifecycleCheckSpot() external view;
    function lifecycleCollectFees() external;
    function removeLiquidityForExit(uint128 liquidity) external returns (uint256, uint256);
    function payExact(IERC20 token, address recipient, uint256 amount) external;
}

interface IKeeperMarket {
    function lifecycleModule() external view returns (address);
    function policy() external view returns (MintwareMarketPolicy);
    function feesOwed0() external view returns (uint256);
    function feesOwed1() external view returns (uint256);
    function owner() external view returns (address);
    function token0() external view returns (IERC20Metadata);
    function token1() external view returns (IERC20Metadata);
    function quoteAsset() external view returns (address);
    function nonQuoteMark() external view returns (IMarketAssetMark);
    function adapter0() external view returns (IMarketAdapterBinding);
    function adapter1() external view returns (IMarketAdapterBinding);
    function totalNav() external view returns (uint256);
    function activated() external view returns (bool);
    function poolManager() external view returns (IPoolManager);
    function poolKey() external view returns (PoolKey memory);
    function tickLower() external view returns (int24);
    function tickUpper() external view returns (int24);
    function positionLiquidity() external view returns (uint128);
    function lastRecenterAt() external view returns (uint256);
    function recenterCooldown() external view returns (uint64);
    function recenterEdgeTicks() external view returns (int24);
    function maxRecenterTickMove() external view returns (int24);
    function allocateIdle(uint256, uint256) external;
    function deployLiquidity(uint256, uint256, bool, uint256, uint256, uint160, uint128)
        external returns (uint128, uint256, uint256);
}

/// @notice Lifecycle callback executor and bounded keeper role for a Mintware market owner.
/// @dev Intended only for delegatecall from the configured engine. Its own runtime stores no assets or
///      claim state; keeper state uses a namespaced engine slot. PoolManager and token calls execute
///      as the engine address, and the engine persists
///      the returned liquidity and range state.
contract MintwareMarketLifecycleModule {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    // A namespaced constructor flag keeps runtime bytecode independent of deployment address,
    // preserving the shared engine codehash pin. Engine storage leaves this slot unset.
    bytes32 private constant DIRECT_CALL_SLOT = keccak256("mintware.market.lifecycle.direct-call.v1");
    error DelegateCallOnly();
    address private _recoveryModule;
    bytes32 private constant EXPECTED_RECOVERY_CODEHASH = 0xdd76e825da26f108540bda1eb62b63ef5f8765b4ecfbc5793ef37c0d113f1db1;

    constructor() {
        _recoveryModule = address(new MintwareMarketRecoveryModule());
        bytes32 slot = DIRECT_CALL_SLOT;
        assembly ("memory-safe") { sstore(slot, 1) }
    }

    modifier onlyDelegateCall() {
        bytes32 slot = DIRECT_CALL_SLOT;
        uint256 direct;
        assembly ("memory-safe") { direct := sload(slot) }
        if (direct != 0) revert DelegateCallOnly();
        _;
    }

    /// @dev Internal delegatecall from the guardian base only; not routed by the engine fallback.
    /// The owner check and compiler-derived storage slot belong to that base.
    function configurePauseDuration(uint256 storageSlot, uint256 seconds_, uint8 op) external onlyDelegateCall {
        MWPauseDuration.configure(storageSlot, seconds_, op);
    }

    error AlreadyActivated();
    error AdapterNavUnavailable(address adapter);
    error NestedUnlock();
    event PositionRecentered(int24 oldLower, int24 oldUpper, int24 newLower, int24 newUpper, uint128 liquidity);

    /// @dev The engine checks ownership and persists the validated bindings after this returns.
    function configureAdapters(address adapter0_, address adapter1_) external onlyDelegateCall {
        IKeeperMarket e = IKeeperMarket(address(this));
        if (e.activated() || address(e.adapter0()) != address(0) || address(e.adapter1()) != address(0)) {
            revert AlreadyActivated();
        }
        if (adapter0_ == address(0) || adapter1_ == address(0) || adapter0_ == adapter1_) revert InvalidAdapter();
        IMarketAdapterBinding candidate0 = IMarketAdapterBinding(adapter0_);
        IMarketAdapterBinding candidate1 = IMarketAdapterBinding(adapter1_);
        if (
            adapter0_.code.length == 0 || adapter1_.code.length == 0
                || address(candidate0.asset()) != address(e.token0()) || address(candidate1.asset()) != address(e.token1())
                || candidate0.vault() != address(this) || candidate1.vault() != address(this)
        ) revert InvalidAdapter();
    }

    /// @dev Ownership and the final activated write belong to the engine. The self-call uses the
    /// engine's virtual price path (including owned-pool freshness), never its relaxed exit price.
    function activate() external onlyDelegateCall {
        IKeeperMarket e = IKeeperMarket(address(this));
        if (e.activated()) revert AlreadyActivated();
        IMarketAdapterBinding a0 = e.adapter0();
        IMarketAdapterBinding a1 = e.adapter1();
        if (address(a0) == address(0) || address(a1) == address(0)) revert InvalidAdapter();
        IMarketLifecycleHost(address(this)).lifecycleCheckSpot();
        _checkAdapterNav(a0);
        _checkAdapterNav(a1);
    }

    /// @dev Uncapped valuation with exact ABI validation. Harvest has an outer rollback/gas
    /// boundary in Core; exit selection alone caps its NAV probe in the recovery module.
    function adapterAssets(IMarketAdapterBinding adapter) public view returns (bool ok, uint256 assets) {
        return MWAdapterCall.read(address(adapter), abi.encodeCall(IYieldAdapter.totalAssets, ()), gasleft());
    }

    function _checkAdapterNav(IMarketAdapterBinding adapter) private view {
        try adapter.totalAssets() returns (uint256) {} catch {
            revert AdapterNavUnavailable(address(adapter));
        }
    }

    /// @dev Only the engine wrapper supplies these compiler-derived slots. Its nonReentrant,
    /// pause and product hooks run first. The fallback never routes this selector with raw arguments.
    function recenter(uint128 minLiquidity, uint256 unlockSlot, uint256 recenterSlot) external onlyDelegateCall {
        IKeeperMarket e = IKeeperMarket(address(this));
        if (e.positionLiquidity() == 0 || minLiquidity == 0) revert InsufficientLiquidity();
        if (block.timestamp < e.lastRecenterAt() + e.recenterCooldown()) revert RecenterNotDue();
        IPoolManager manager = e.poolManager();
        PoolKey memory key = e.poolKey();
        IMarketLifecycleHost host = IMarketLifecycleHost(address(this));
        host.lifecycleCheckSpot();
        (, int24 currentTick,,) = manager.getSlot0(key.toId());
        int24 oldLower = e.tickLower();
        int24 oldUpper = e.tickUpper();
        int24 edge = e.recenterEdgeTicks();
        int24 maxMove = e.maxRecenterTickMove();
        recenterBounds(currentTick, oldLower, oldUpper, edge, maxMove, key.tickSpacing);
        host.lifecycleCollectFees();

        // Token callbacks during fee collection must not leave the price or bounds stale.
        host.lifecycleCheckSpot();
        (, int24 postCollectTick,,) = manager.getSlot0(key.toId());
        (int24 newLower, int24 newUpper) =
            recenterBounds(postCollectTick, oldLower, oldUpper, edge, maxMove, key.tickSpacing);
        bytes memory data = abi.encode(uint8(4), newLower, newUpper, minLiquidity);
        bytes32 activeHash;
        assembly ("memory-safe") { activeHash := sload(unlockSlot) }
        if (activeHash != bytes32(0)) revert NestedUnlock();
        activeHash = keccak256(data);
        assembly ("memory-safe") { sstore(unlockSlot, activeHash) }
        bytes memory result = manager.unlock(data);
        assembly ("memory-safe") { sstore(unlockSlot, 0) }
        (int24 actualLower, int24 actualUpper,,) = abi.decode(result, (int24, int24, uint256, uint256));
        if (actualLower != newLower || actualUpper != newUpper) revert InvalidConfiguration();
        // The authenticated engine unlock callback has already persisted ticks and liquidity.
        assembly ("memory-safe") { sstore(recenterSlot, timestamp()) }
        host.lifecycleCheckSpot();
        emit PositionRecentered(oldLower, oldUpper, newLower, newUpper, e.positionLiquidity());
    }

    error InvalidConfiguration();
    error InsufficientLiquidity();
    error InvalidSwap();

    /// @dev Gas and return-copy bounded. Unavailable, malformed or hostile policy reads fail open.
    function feeTerms(MintwareMarketPolicy policy, address engine)
        public view returns (uint256 bps, address recipient)
    {
        bytes memory input = abi.encodeCall(MintwareMarketPolicy.feeTerms, (engine));
        uint256 rawRecipient;
        bool valid;
        assembly ("memory-safe") {
            let output := mload(0x40)
            valid := staticcall(30000, policy, add(input, 32), mload(input), output, 64)
            valid := and(valid, eq(returndatasize(), 64))
            bps := mload(output)
            rawRecipient := mload(add(output, 32))
        }
        if (!valid || rawRecipient > type(uint160).max) return (0, address(0));
        return (bps, address(uint160(rawRecipient)));
    }

    using SafeERC20 for IERC20;
    error InvalidAdapter();
    error AdapterReceiptMismatch();

    event AdapterYieldCollected(address indexed token, uint256 gross, uint256 fee);

    /// @dev Internal delegatecall only. Zero withdrawal means best-effort yield crystallization.
    /// Marks include contributed principal and retain losses until recovery. Fees reserve only
    /// actual cash receipts; no recipient transfer or fee-related dependency on exit liquidity.
    function adapterMove(IMarketAdapterBinding adapter, IERC20 token, uint256 amount, bool supply)
        external onlyDelegateCall returns (uint256 received, uint256 fee)
    {
        return _adapterMove(adapter, token, amount, supply);
    }

    function _adapterMove(IMarketAdapterBinding adapter, IERC20 token, uint256 amount, bool supply)
        private returns (uint256 received, uint256 fee)
    {
        MWAdapterYieldStorage.Layout storage s = MWAdapterYieldStorage.layout();
        // Deposit and explicit allocation collect before entering here. Never crystallize
        // again after deposit has captured its pricing NAV: partial recalls would charge
        // that second fee to the new contribution rather than the existing portfolio.
        (bool readable, uint256 assets) = adapterAssets(adapter);
        if (!readable) {
            if (!supply && amount == 0) return (0, 0);
            revert AdapterNavUnavailable(address(adapter));
        }
        uint256 mark = s.highWaterMark[address(token)];
        uint256 gain = assets > mark ? assets - mark : 0;
        uint256 beforeBalance = token.balanceOf(address(this));
        if (supply) {
            if (amount == 0 || amount > beforeBalance || amount > adapter.maxSuppliable()) revert InvalidAdapter();
            token.forceApprove(address(adapter), amount);
            adapter.deposit(amount);
            token.forceApprove(address(adapter), 0);
            uint256 afterBalance = token.balanceOf(address(this));
            if (beforeBalance < afterBalance || beforeBalance - afterBalance != amount) revert AdapterReceiptMismatch();
            // Adding principal never erases a pre-existing loss or creates a taxable gain.
            s.highWaterMark[address(token)] = mark + amount;
        } else {
            bool harvestOnly = amount == 0;
            (uint256 bps, address recipient) = feeTerms(IKeeperMarket(address(this)).policy(), address(this));
            if (bps > 2000 || recipient == address(0)) bps = 0;
            if (harvestOnly) {
                if (gain == 0) return (0, 0);
                if (bps == 0) {
                    s.highWaterMark[address(token)] = assets;
                    return (0, 0);
                }
                // Core bounds the complete harvest self-call at 5M, including both NAV reads.
                try adapter.withdraw(gain) {} catch { return (0, 0); }
            } else adapter.withdraw(amount);
            uint256 afterBalance = token.balanceOf(address(this));
            if (afterBalance < beforeBalance) revert AdapterReceiptMismatch();
            received = afterBalance - beforeBalance;
            (bool afterReadable, uint256 afterAssets) = adapterAssets(adapter);
            if (!afterReadable) revert AdapterNavUnavailable(address(adapter));
            uint256 removed = assets > afterAssets ? assets - afterAssets : 0;
            uint256 realised = Math.min(gain, Math.min(received, removed));
            // Below the mark, retire only the withdrawing capital's proportional loss history.
            // Above it, remove gains first, then principal; unrealised gains stay taxable.
            s.highWaterMark[address(token)] = assets < mark
                ? (assets == 0 ? mark : Math.mulDiv(mark, afterAssets, assets, Math.Rounding.Ceil))
                : (removed > gain ? mark - Math.min(mark, removed - gain) : mark);
            if (realised != 0) {
                fee = Math.mulDiv(realised, bps, 10000);
                emit AdapterYieldCollected(address(token), realised, fee);
            }
        }
    }

    /// @dev The getter reads the original module's constructor state, never engine storage.
    /// The runtime check also rejects a lookalike module constructor with a substituted helper.
    function recoveryModule() external view returns (address target) {
        target = _recoveryModule;
        if (target.codehash != EXPECTED_RECOVERY_CODEHASH) revert InvalidConfiguration();
    }

    function quantityExit(uint256 shares, uint256 supply, address to)
        external onlyDelegateCall returns (bool, uint256, uint256)
    {
        address origin = IKeeperMarket(address(this)).lifecycleModule();
        address target = MintwareMarketLifecycleModule(origin).recoveryModule();
        (bool ok, bytes memory result) = target.delegatecall(
            abi.encodeCall(MintwareMarketRecoveryModule.quantityExit, (shares, supply, to)));
        if (!ok) assembly ("memory-safe") { revert(add(result, 32), mload(result)) }
        return abi.decode(result, (bool, uint256, uint256));
    }

    // Namespaced storage belongs to the engine under delegatecall; no inherited layout coupling.
    bytes32 private constant KEEPER_SLOT = keccak256("mintware.market.keeper.v1");
    uint256 private constant DELAY = 48 hours;
    uint256 private constant PERIOD = 24 hours;
    uint256 private constant MIN_INTERVAL = 60;
    struct Move { uint256 at; uint256 value; }
    struct KeeperStorage {
        // Identity and usage stay local; bounds and their proposals live in policy.
        uint256 keeperAddress;
        uint256 pendingKeeper;
        uint256 keeperEta;
        uint256 last;
        uint256 head;
        uint256 tail;
        uint256 total;
        bool entered;
        mapping(uint256 => Move) moves;
    }
    event KeeperParameter(uint8 indexed param, uint256 value, uint256 eta);
    event KeeperAction(uint8 indexed action, uint256 amount0, uint256 amount1, uint256 valueQuote,
        bytes32 reasonCode, bytes32 decisionHash);
    error KeeperUnauthorized();
    error KeeperLimit();
    error KeeperTimelock();

    function _keeperStorage() private pure returns (KeeperStorage storage s) {
        bytes32 slot = KEEPER_SLOT;
        assembly ("memory-safe") { s.slot := slot }
    }

    function keeper() external view returns (address) {
        return address(uint160(_keeperStorage().keeperAddress));
    }

    /// @notice Exact rolling total over (now - 24h, now]; expired entries are excluded without writes.
    function keeperState() external view returns (uint256[6] memory limits, uint256[6] memory pending,
        uint256[6] memory eta, uint256 last, uint256 rolling) {
        KeeperStorage storage s = _keeperStorage();
        rolling = s.total;
        for (uint256 i = s.head; i < s.tail && s.moves[i].at + PERIOD <= block.timestamp; ++i)
            rolling -= s.moves[i].value;
        limits[0] = s.keeperAddress; pending[0] = s.pendingKeeper; eta[0] = s.keeperEta;
        MintwareMarketPolicy p = IKeeperMarket(address(this)).policy();
        for (uint8 i = 1; i < 6; ++i)
            (limits[i], pending[i], eta[i]) = p.settings(address(this), i + 1);
        return (limits, pending, eta, s.last, rolling);
    }

    /// @notice op: 0 propose/tighten, 1 confirm, 2 cancel. First activation also waits 48h.
    /// Only param 0 (keeper identity) remains here; bounds are configured by the policy owner.
    function keeperConfigure(uint8 param, uint256 value, uint8 op) external onlyDelegateCall {
        KeeperStorage storage s = _keeperStorage();
        if (msg.sender != IKeeperMarket(address(this)).owner() || s.entered) revert KeeperUnauthorized();
        if (param != 0 || op > 2 || value > type(uint160).max) revert KeeperLimit();
        if (op == 2) {
            delete s.keeperEta; delete s.pendingKeeper;
        } else if (op == 1) {
            if (s.keeperEta == 0 || block.timestamp < s.keeperEta) revert KeeperTimelock();
            s.keeperAddress = s.pendingKeeper;
            delete s.keeperEta; delete s.pendingKeeper;
        } else if (value == 0) {
            s.keeperAddress = 0;
            delete s.keeperEta; delete s.pendingKeeper;
        } else {
            s.pendingKeeper = value; s.keeperEta = block.timestamp + DELAY;
        }
        emit KeeperParameter(0, op == 0 && value != 0 ? value : s.keeperAddress, s.keeperEta);
    }

    function _bounds() private view returns (uint256[5] memory) {
        return IKeeperMarket(address(this)).policy().keeperBounds(address(this));
    }

    function _unitPrices() private view returns (uint256 p0, uint256 p1, uint256 scale0, uint256 scale1) {
        IKeeperMarket e = IKeeperMarket(address(this));
        (uint256 mark,) = e.nonQuoteMark().latestMark();
        bool q0 = e.quoteAsset() == address(e.token0());
        uint8 qd = IERC20Metadata(e.quoteAsset()).decimals();
        return (q0 ? 1e18 : mark, q0 ? mark : 1e18,
            10 ** (18 + e.token0().decimals() - qd), 10 ** (18 + e.token1().decimals() - qd));
    }

    function _value(uint256 a, uint256 b, bool up) private view returns (uint256) {
        (uint256 p0, uint256 p1, uint256 s0, uint256 s1) = _unitPrices();
        Math.Rounding rounding = up ? Math.Rounding.Ceil : Math.Rounding.Floor;
        return Math.mulDiv(a, p0, s0, rounding) + Math.mulDiv(b, p1, s1, rounding);
    }

    function _begin(uint256 a, uint256 b) private returns (uint256 value) {
        KeeperStorage storage s = _keeperStorage();
        if (msg.sender == address(0) || msg.sender != address(uint160(s.keeperAddress)) || s.entered)
            revert KeeperUnauthorized();
        s.entered = true;
        IKeeperMarket(address(this)).totalNav(); // activation and fresh mark, including owned-pool guards
        uint256[5] memory limits = _bounds();
        uint256 interval = limits[2] < MIN_INTERVAL ? MIN_INTERVAL : limits[2];
        if (s.tail != 0 && block.timestamp < s.last + interval) revert KeeperLimit();
        value = _value(a, b, true);
        if (value == 0 || value > limits[0]) revert KeeperLimit();
        while (s.head < s.tail && s.moves[s.head].at + PERIOD <= block.timestamp) {
            s.total -= s.moves[s.head].value;
            delete s.moves[s.head++];
        }
        if (s.total + value > limits[1]) revert KeeperLimit();
        s.total += value;
        s.moves[s.tail++] = Move(block.timestamp, value);
        s.last = block.timestamp;
    }

    function _finish(uint8 action, uint256 a, uint256 b, uint256 value, bytes32 reason, bytes32 hash) private {
        IKeeperMarket e = IKeeperMarket(address(this));
        KeeperStorage storage s = _keeperStorage();
        uint256 nav = e.totalNav();
        // Only immediately recallable adapter assets count toward the exit reserve.
        uint256 idle = _value((e.token0().balanceOf(address(this)) - e.feesOwed0()) + e.adapter0().maxWithdrawable(),
            (e.token1().balanceOf(address(this)) - e.feesOwed1()) + e.adapter1().maxWithdrawable(), false);
        if (idle < Math.mulDiv(nav, _bounds()[4], 10000, Math.Rounding.Ceil)) revert KeeperLimit();
        s.entered = false;
        emit KeeperAction(action, a, b, value, reason, hash);
    }

    function keeperAllocateIdle(uint256 amount0, uint256 amount1, bytes32 reasonCode, bytes32 decisionHash) external onlyDelegateCall {
        uint256 value = _begin(amount0, amount1);
        IKeeperMarket(address(this)).allocateIdle(amount0, amount1);
        _finish(0, amount0, amount1, value, reasonCode, decisionHash);
    }

    /// @dev Charge a conservative envelope: ALL raw balances + requested recalls + swap input.
    /// This covers deployment of pre-existing cash even with zero recall, and counts swaps separately.
    /// Unused envelope is deliberately not refunded. Reverts roll back the entire action and ledger.
    function keeperDeployLiquidity(uint256 amount0, uint256 amount1, bool zeroForOne, uint256 amountIn,
        uint256 minAmountOut, uint160 sqrtPriceLimitX96, uint128 minLiquidity,
        bytes32 reasonCode, bytes32 decisionHash) external onlyDelegateCall returns (uint128, uint256, uint256) {
        IKeeperMarket e = IKeeperMarket(address(this));
        uint256 a = (e.token0().balanceOf(address(this)) - e.feesOwed0()) + amount0 + (zeroForOne ? amountIn : 0);
        uint256 b = (e.token1().balanceOf(address(this)) - e.feesOwed1()) + amount1 + (zeroForOne ? 0 : amountIn);
        uint256 value = _begin(a, b);
        if (amountIn != 0) {
            (uint256 p0, uint256 p1, uint256 s0, uint256 s1) = _unitPrices();
            uint256 inputValue = Math.mulDiv(amountIn, zeroForOne ? p0 : p1, zeroForOne ? s0 : s1, Math.Rounding.Ceil);
            uint256 output = Math.mulDiv(inputValue, zeroForOne ? s1 : s0, zeroForOne ? p1 : p0, Math.Rounding.Ceil);
            if (minAmountOut < Math.mulDiv(output, 10000 - _bounds()[3], 10000, Math.Rounding.Ceil))
                revert KeeperLimit();
        }
        (uint128 added, uint256 actualIn, uint256 out) = e.deployLiquidity(amount0, amount1,
            zeroForOne, amountIn, minAmountOut, sqrtPriceLimitX96, minLiquidity);
        _finish(1, a, b, value, reasonCode, decisionHash);
        return (added, actualIn, out);
    }

    /// @dev Action values match MintwareMarketEngine.UnlockAction.
    function executeCallback(
        IPoolManager poolManager,
        PoolKey calldata poolKey,
        int24 tickLower,
        int24 tickUpper,
        IERC20 token0,
        IERC20 token1,
        uint8 action,
        bytes calldata data,
        uint128 currentLiquidity
    ) external onlyDelegateCall returns (uint128 nextLiquidity, bytes memory result) {
        if (action == 0) {
            (uint256 amount0, uint256 amount1) = MWV4PositionEngine.modifyAssets(
                poolManager, poolKey, ModifyLiquidityParams(tickLower, tickUpper, 0, bytes32(0)), token0, token1
            );
            return (currentLiquidity, abi.encode(amount0, amount1));
        }

        if (action == 1) {
            (, int128 delta, uint256 max0, uint256 max1) =
                abi.decode(data, (uint8, int128, uint256, uint256));
            if (delta <= 0 || max0 > type(uint128).max || max1 > type(uint128).max) {
                revert InvalidConfiguration();
            }
            (uint256 used0, uint256 used1) = MWV4PositionEngine.modifyAssets(
                poolManager,
                poolKey,
                ModifyLiquidityParams({
                    tickLower: tickLower,
                    tickUpper: tickUpper,
                    liquidityDelta: delta,
                    salt: bytes32(0)
                }),
                token0,
                token1
            );
            if (used0 > max0 || used1 > max1) revert InvalidConfiguration();
            return (currentLiquidity + uint128(delta), abi.encode(used0, used1));
        }

        if (action == 2) {
            (, int128 delta) = abi.decode(data, (uint8, int128));
            if (delta >= 0 || uint128(-delta) > currentLiquidity) revert InsufficientLiquidity();
            (uint256 received0, uint256 received1) = MWV4PositionEngine.modifyAssets(
                poolManager,
                poolKey,
                ModifyLiquidityParams({
                    tickLower: tickLower,
                    tickUpper: tickUpper,
                    liquidityDelta: delta,
                    salt: bytes32(0)
                }),
                token0,
                token1
            );
            return (currentLiquidity - uint128(-delta), abi.encode(received0, received1));
        }

        if (action == 3) {
            (, bool zeroForOne, uint256 amountIn, uint160 sqrtPriceLimitX96) =
                abi.decode(data, (uint8, bool, uint256, uint160));
            if (amountIn == 0 || amountIn > uint256(type(int256).max)) revert InvalidSwap();
            BalanceDelta delta = poolManager.swap(
                poolKey,
                SwapParams({
                    zeroForOne: zeroForOne,
                    amountSpecified: -int256(amountIn),
                    sqrtPriceLimitX96: sqrtPriceLimitX96
                }),
                bytes("")
            );
            (uint256 amountOut, bool exactOutputReceived) =
                MWV4Settlement.settleSwapDeltaExactOutput(poolManager, poolKey, delta, zeroForOne);
            if (!exactOutputReceived) revert InvalidSwap();
            return (currentLiquidity, abi.encode(amountOut));
        }

        if (action == 4) {
            (, int24 nextLower, int24 nextUpper, uint128 minLiquidity) =
                abi.decode(data, (uint8, int24, int24, uint128));
            if (
                currentLiquidity == 0 || currentLiquidity > uint128(type(int128).max)
                    || nextLower >= nextUpper || minLiquidity == 0
            ) revert InsufficientLiquidity();

            (uint160 sqrtPriceBefore,,,) = poolManager.getSlot0(poolKey.toId());
            uint256 before0 = token0.balanceOf(address(this));
            uint256 before1 = token1.balanceOf(address(this));
            MWV4PositionEngine.modifyAssets(
                poolManager,
                poolKey,
                ModifyLiquidityParams({
                    tickLower: tickLower,
                    tickUpper: tickUpper,
                    liquidityDelta: -int128(currentLiquidity),
                    salt: bytes32(0)
                }),
                token0,
                token1
            );
            uint256 available0 = token0.balanceOf(address(this)) - before0;
            uint256 available1 = token1.balanceOf(address(this)) - before1;
            (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
            if (sqrtPriceX96 != sqrtPriceBefore) revert InvalidConfiguration();
            uint128 recenteredLiquidity = MWV4PositionMath.liquidityForAmounts(
                sqrtPriceX96,
                TickMath.getSqrtPriceAtTick(nextLower),
                TickMath.getSqrtPriceAtTick(nextUpper),
                available0,
                available1
            );
            if (
                recenteredLiquidity < minLiquidity || recenteredLiquidity == 0
                    || recenteredLiquidity > uint128(type(int128).max)
            ) revert InsufficientLiquidity();
            (uint256 used0, uint256 used1) = MWV4PositionEngine.modifyAssets(
                poolManager,
                poolKey,
                ModifyLiquidityParams({
                    tickLower: nextLower,
                    tickUpper: nextUpper,
                    liquidityDelta: int128(recenteredLiquidity),
                    salt: bytes32(0)
                }),
                token0,
                token1
            );
            if (used0 > available0 || used1 > available1) revert InvalidConfiguration();
            (uint160 sqrtPriceAfter,,,) = poolManager.getSlot0(poolKey.toId());
            if (sqrtPriceAfter != sqrtPriceBefore) revert InvalidConfiguration();
            return (recenteredLiquidity, abi.encode(nextLower, nextUpper, used0, used1));
        }

        revert InvalidConfiguration();
    }
    error PoolMarkDeviationExceeded();

    /// @notice Pure valuation guard shared by entry, recenter and incomplete exits.
    /// Preserves raw quote units, flooring, zero checks and the engine's revert selector.
    function assertPoolSpotNearMark(uint256 price, uint160 sqrtPriceX96, bool quoteIsToken0,
        uint8 assetDecimals, uint8 quoteDecimals, uint16 maxDeviationBps) external pure {
        uint256 assetUnit = 10 ** assetDecimals;
        uint256 markedQuoteRaw = MWMarketValuation.quoteValueRaw(assetUnit, assetDecimals, quoteDecimals, price);
        uint256 poolQuoteRaw = MWV4PositionMath.quoteValue(assetUnit, sqrtPriceX96, quoteIsToken0);
        if (markedQuoteRaw == 0 || poolQuoteRaw == 0) revert PoolMarkDeviationExceeded();
        uint256 deviation = poolQuoteRaw > markedQuoteRaw
            ? poolQuoteRaw - markedQuoteRaw : markedQuoteRaw - poolQuoteRaw;
        if (deviation > Math.mulDiv(markedQuoteRaw, maxDeviationBps, 10000)) revert PoolMarkDeviationExceeded();
    }

    error RecenterNotDue();
    error RecenterMoveExceeded();
    function recenterBounds(int24 currentTick, int24 oldLower, int24 oldUpper,
        int24 recenterEdgeTicks, int24 maxRecenterTickMove, int24 spacing)
        public pure returns (int24 newLower, int24 newUpper) {
        if (
            int256(currentTick) > int256(oldLower) + int256(recenterEdgeTicks)
                && int256(currentTick) < int256(oldUpper) - int256(recenterEdgeTicks)
        ) revert RecenterNotDue();

        int24 width = oldUpper - oldLower;
        int24 alignedTick = MWV4TickSpacing.alignDown(currentTick, spacing);
        int24 lowerHalfWidth = MWV4TickSpacing.alignDown(width / 2, spacing);
        newLower = alignedTick - lowerHalfWidth;
        newUpper = newLower + width;
        int256 move = int256(newLower) - int256(oldLower);
        if (move < 0) move = -move;
        if (move == 0) revert RecenterNotDue();
        if (move > int256(maxRecenterTickMove)) revert RecenterMoveExceeded();
        TickMath.getSqrtPriceAtTick(newLower);
        TickMath.getSqrtPriceAtTick(newUpper);
    }
}
