// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {MintwareMarketPolicy} from "./MintwareMarketPolicy.sol";
import {MintwareMarketLifecycleModule, IMarketLifecycleHost} from "./MintwareMarketLifecycleModule.sol";

import {MintwareV4PoolVault} from "./MintwareV4PoolVault.sol";
import {IYieldAdapter} from "./IYieldAdapter.sol";
import {IMarketAdapterBinding} from "./IMarketAdapterBinding.sol";
import {IMarketAssetMark} from "./IMarketAssetMark.sol";
import {MWMarketShareMath} from "../lib/MWMarketShareMath.sol";
import {MWMarketValuation} from "../lib/MWMarketValuation.sol";
import {MWV4PositionMath} from "../lib/MWV4PositionMath.sol";
import {MWV4TickSpacing} from "../lib/MWV4TickSpacing.sol";
import {MWExactTransfer} from "../lib/MWExactTransfer.sol";

/// @title MintwareMarketEngineCore
/// @notice Shared implementation for versioned, one-pool quote-valued market claims.
/// @dev Measures deposits, manages marked liquidity and adapters, and supports pro-rata in-kind exits.
abstract contract MintwareMarketEngineCore is MintwareV4PoolVault, ERC20, IUnlockCallback {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;
    using MWExactTransfer for IERC20;

    uint16 private constant BPS = 10_000;
    uint16 public constant FEE_CEILING_BPS = 2000;
    uint256 public feesOwed0;
    uint256 public feesOwed1;
    enum UnlockAction {
        Collect,
        Add,
        Remove,
        Swap,
        Recenter
    }

    struct MarketConfig {
        address poolManager;
        PoolKey poolKey;
        address quoteAsset;
        address nonQuoteMark;
        address lifecycleModule;
        address policy;
        address initialOwner;
        int24 tickLower;
        int24 tickUpper;
        uint64 maxMarkAge;
        uint16 maxSpotMarkDeviationBps;
        uint256 minInitialContribution;
        uint256 principalCap;
        uint16 maxPositionBps;
        int24 recenterEdgeTicks;
        int24 maxRecenterTickMove;
        uint64 recenterCooldown;
    }

    MintwareMarketPolicy public immutable policy;
    // Policy pushes confirmed rotations atomically. Ordinary share operations need no policy read.
    address public reserveAddress;
    IERC20 public immutable token0;
    IERC20 public immutable token1;
    IERC20 public immutable quoteAsset;
    IMarketAssetMark public immutable nonQuoteMark;
    MintwareMarketLifecycleModule public immutable lifecycleModule;
    uint8 internal immutable token0Decimals;
    uint8 internal immutable token1Decimals;
    uint8 internal immutable quoteDecimals;
    bool internal immutable quoteIsToken0;
    uint64 internal immutable maxMarkAge;
    uint16 internal immutable maxSpotMarkDeviationBps;
    /// @dev 10**(nonQuoteDecimals + 18 - quoteDecimals): raw non-quote units whose spot quote value equals the WAD price.
    uint256 internal immutable spotPriceProbe;
    uint256 internal immutable minInitialContribution;
    uint256 internal immutable principalCap;
    uint16 internal immutable maxPositionBps;
    int24 public immutable recenterEdgeTicks;
    int24 public immutable maxRecenterTickMove;
    uint64 public immutable recenterCooldown;

    IMarketAdapterBinding public adapter0;
    IMarketAdapterBinding public adapter1;
    bool public activated;
    uint128 public positionLiquidity;
    uint256 public lastRecenterAt;
    bytes32 internal _activeUnlockHash;

    event EngineActivated(address indexed adapter0, address indexed adapter1, address indexed mark);
    event Deposited(address indexed account, uint256 amount0, uint256 amount1, uint256 shares);
    event IdleAllocated(uint256 amount0, uint256 amount1);
    event IdleRecalled(uint256 amount0, uint256 amount1);
    event LiquidityDeployed(uint128 liquidity, uint256 used0, uint256 used1);
    event IdleSwapped(bool zeroForOne, uint256 amountIn, uint256 amountOut, uint160 sqrtPriceLimitX96);
    event TradingFeesCollected(uint256 gross0, uint256 gross1, uint256 fee0, uint256 fee1);
    event FeesClaimed(address indexed recipient, uint256 amount0, uint256 amount1);
    event FeesCollected(uint256 amount0, uint256 amount1);
    event PositionRecentered(int24 oldLower, int24 oldUpper, int24 newLower, int24 newUpper, uint128 liquidity);
    event Withdrawn(address indexed account, address indexed recipient, uint256 sharesBurned, uint256 amount0, uint256 amount1);

    error InvalidPool();
    error InvalidQuoteAsset();
    error InvalidRange();
    error InvalidConfiguration();
    error InvalidTokenDecimals();
    error InvalidAdapter();
    error AlreadyActivated();
    error NotActivated();
    error UnexpectedUnlock();
    error NestedUnlock();
    error ZeroAmount();
    error InitialContributionTooSmall();
    error ZeroShares();
    error InvalidRecipient();
    error PrincipalCapExceeded();
    error ReserveCapExceeded();
    error PositionCapExceeded();
    error InsufficientLiquidity();
    error ExitMinimumNotMet();
    error NotSelf();
    error AdapterReceiptMismatch();
    error AdapterNavUnavailable(address adapter);
    error InvalidSwap();
    error ExitMarkUnavailable();
    error PoolMarkDeviationExceeded();
    error RecenterNotDue();
    error RecenterMoveExceeded();

    constructor(MarketConfig memory config, bool allowHookedPool, bytes32 expectedModuleCodehash)
        MintwareV4PoolVault(config.poolManager, config.initialOwner)
        ERC20("Mintware Market Share", "MWMS")
    {
        address currency0 = Currency.unwrap(config.poolKey.currency0);
        address currency1 = Currency.unwrap(config.poolKey.currency1);
        if (
            currency0 == address(0) || currency1 == address(0) || currency0 >= currency1
                || currency0.code.length == 0 || currency1.code.length == 0
                || (!allowHookedPool && address(config.poolKey.hooks) != address(0))
                || config.poolKey.tickSpacing <= 0
                || (config.poolKey.fee > 1_000_000
                    && !(allowHookedPool && address(config.poolKey.hooks) != address(0)
                        && config.poolKey.fee == 0x800000))
        ) revert InvalidPool();
        if (config.quoteAsset != currency0 && config.quoteAsset != currency1) revert InvalidQuoteAsset();
        if (
            config.nonQuoteMark == address(0) || config.nonQuoteMark.code.length == 0
                || config.lifecycleModule == address(0)
                || config.lifecycleModule.codehash != expectedModuleCodehash
                || config.policy.code.length == 0
                || config.maxMarkAge == 0
        ) {
            revert InvalidConfiguration();
        }
        IMarketAssetMark markSource = IMarketAssetMark(config.nonQuoteMark);
        // Hooked wrappers validate the mark's underlying against their pinned adapter factory.
        // Preserve PoolKey ordering: settlement assets must never be re-sorted.
        if (allowHookedPool) {
            if (config.quoteAsset == currency0) currency1 = markSource.asset();
            else currency0 = markSource.asset();
        }
        address expectedAsset = config.quoteAsset == currency0 ? currency1 : currency0;
        if (markSource.asset() != expectedAsset || markSource.quoteAsset() != config.quoteAsset) {
            revert InvalidConfiguration();
        }
        if (
            config.tickLower >= config.tickUpper || config.tickLower % config.poolKey.tickSpacing != 0
                || config.tickUpper % config.poolKey.tickSpacing != 0
        ) revert InvalidRange();
        if (
            config.maxSpotMarkDeviationBps == 0 || config.maxSpotMarkDeviationBps > BPS
                || config.minInitialContribution == 0 || config.principalCap < config.minInitialContribution
                || config.maxPositionBps == 0 || config.maxPositionBps > BPS
                || config.recenterEdgeTicks <= 0 || config.maxRecenterTickMove <= 0
                || config.recenterCooldown == 0
        ) revert InvalidConfiguration();
        int256 initialWidth = int256(config.tickUpper) - int256(config.tickLower);
        if (int256(config.recenterEdgeTicks) * 2 >= initialWidth) revert InvalidConfiguration();

        uint8 decimals0 = IERC20Metadata(currency0).decimals();
        uint8 decimals1 = IERC20Metadata(currency1).decimals();
        if (decimals0 > 18 || decimals1 > 18) revert InvalidTokenDecimals();

        (uint160 sqrtPriceX96,,,) = IPoolManager(config.poolManager).getSlot0(config.poolKey.toId());
        if (sqrtPriceX96 == 0) revert InvalidPool();
        // Reuse TickMath validation for both bounds before storing the immutable pool configuration.
        TickMath.getSqrtPriceAtTick(config.tickLower);
        TickMath.getSqrtPriceAtTick(config.tickUpper);

        poolKey = config.poolKey;
        tickLower = config.tickLower;
        tickUpper = config.tickUpper;
        token0 = IERC20(currency0);
        token1 = IERC20(currency1);
        quoteAsset = IERC20(config.quoteAsset);
        nonQuoteMark = markSource;
        lifecycleModule = MintwareMarketLifecycleModule(config.lifecycleModule);
        policy = MintwareMarketPolicy(config.policy);
        (reserveAddress,,) = policy.reserveTerms(address(this));
        token0Decimals = decimals0;
        token1Decimals = decimals1;
        quoteDecimals = config.quoteAsset == currency0 ? decimals0 : decimals1;
        quoteIsToken0 = config.quoteAsset == currency0;
        spotPriceProbe = 10 ** (uint256(config.quoteAsset == currency0 ? decimals1 : decimals0) + 18
            - (config.quoteAsset == currency0 ? decimals0 : decimals1));
        maxMarkAge = config.maxMarkAge;
        maxSpotMarkDeviationBps = config.maxSpotMarkDeviationBps;
        minInitialContribution = config.minInitialContribution;
        principalCap = config.principalCap;
        maxPositionBps = config.maxPositionBps;
        recenterEdgeTicks = config.recenterEdgeTicks;
        maxRecenterTickMove = config.maxRecenterTickMove;
        recenterCooldown = config.recenterCooldown;
    }

    /// @dev Only policy confirmation can change the cached identity; no independent owner setter.
    function setReserveAddress(address reserve) external {
        if (msg.sender != address(policy)) revert InvalidConfiguration();
        reserveAddress = reserve;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        super.transfer(to, value);
        _checkReserve(to);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        super.transferFrom(from, to, value);
        _checkReserve(to);
        return true;
    }

    function _checkReserve(address to) internal view virtual {
        // Burns (including reserve exits) never consult reserve terms. Check the actual post-move
        // balance, including existing/transferred shares; transferFrom uses this hook too.
        if (to != address(0) && to == reserveAddress) policy.checkReserve(address(this));
    }

    /// @dev Only the five keeper ABI selectors reach the pinned module. In particular,
    /// executeCallback MUST NOT be reachable here with caller-chosen PoolManager/token arguments.
    fallback() external {
        bytes4 sig = msg.sig;
        // Only the pinned module, executing as this engine, may use these internal bridges.
        // Keep virtual price checks and fee collection here without adding public ABI methods.
        if (sig == IMarketLifecycleHost.lifecycleCheckSpot.selector
            || sig == IMarketLifecycleHost.lifecycleCollectFees.selector) {
            if (msg.sender != address(this)) revert InvalidConfiguration();
            if (sig == IMarketLifecycleHost.lifecycleCollectFees.selector) _collectFees();
            else {
                (uint256 price0, uint256 price1) = _readPrices();
                (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
                _assertPoolSpotNearMark(price0, price1, sqrtPriceX96);
            }
            return;
        }
        if (sig != MintwareMarketLifecycleModule.keeper.selector
            && sig != MintwareMarketLifecycleModule.keeperState.selector
            && sig != MintwareMarketLifecycleModule.keeperConfigure.selector
            && sig != MintwareMarketLifecycleModule.keeperAllocateIdle.selector
            && sig != MintwareMarketLifecycleModule.keeperDeployLiquidity.selector) revert InvalidConfiguration();
        address target = address(lifecycleModule);
        assembly ("memory-safe") {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), target, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }

    /// @dev Must equal `MintwareMarketLifecycleModule.KEEPER_SLOT` (its keeper identity is the first word).
    bytes32 private constant KEEPER_SLOT = keccak256("mintware.market.keeper.v1");

    /// @dev Self calls originate only from the selector-restricted, codehash-pinned keeper module.
    modifier onlyOwnerOrSelf() {
        if (msg.sender != address(this)) _checkOwner();
        _;
    }

    /// @notice Bind the two dedicated token adapters once, before the engine opens for deposits.
    function configureAdapters(address adapter0_, address adapter1_) external onlyOwner {
        _delegateLifecycle(abi.encodeCall(MintwareMarketLifecycleModule.configureAdapters, (adapter0_, adapter1_)));
        adapter0 = IMarketAdapterBinding(adapter0_);
        adapter1 = IMarketAdapterBinding(adapter1_);
    }

    /// @notice Open deposits after the pool, adapters, and independent non-quote mark are verified.
    function activate() external onlyOwner {
        _delegateLifecycle(abi.encodeCall(MintwareMarketLifecycleModule.activate, ()));
        activated = true;
        emit EngineActivated(address(adapter0), address(adapter1), address(nonQuoteMark));
    }

    function _delegateLifecycle(bytes memory data) private returns (bytes memory) {
        (bool success, bytes memory output) = address(lifecycleModule).delegatecall(data);
        if (!success) assembly ("memory-safe") { revert(add(output, 0x20), mload(output)) }
        return output;
    }

    /// @notice Current marked NAV in quote-token raw units. Pending fees are excluded until `harvest` collects them.
    function totalNav() external view returns (uint256) {
        _requireActivated();
        (uint256 price0, uint256 price1) = _readPrices();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
        return _navAt(price0, price1, sqrtPriceX96);
    }

    /// @notice Deposit either or both pool tokens and mint the same quote-valued portfolio claim.
    function deposit(uint256 amount0, uint256 amount1, uint256 minSharesOut)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 sharesMinted)
    {
        _requireActivated();
        _beforeShareChange();
        if (amount0 == 0 && amount1 == 0) revert ZeroAmount();
        if (minSharesOut == 0) revert ZeroShares();

        _collectFees();
        (uint256 price0, uint256 price1) = _readPrices();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
        _assertPoolSpotNearMark(price0, price1, sqrtPriceX96);
        uint256 supplyBefore = totalSupply();
        uint256 assets0Before = _cash(token0) + _adapterAssets(adapter0);
        uint256 assets1Before = _cash(token1) + _adapterAssets(adapter1);
        uint128 liquidityBefore = positionLiquidity;

        uint256 received0;
        uint256 received1;
        // `safeTransferFromExact` reverts unless this engine's balance rose by exactly `amount`, so the
        // former before/after balance reads were redundant (removed to fund ENGINE-01 within EIP-170).
        if (amount0 != 0) token0.safeTransferFromExact(amount0);
        if (amount1 != 0) token1.safeTransferFromExact(amount1);
        received0 = amount0;
        received1 = amount1;

        // New contributions enter the already-bound per-token yield adapters up to current capacity.
        // Any capacity shortfall stays as liquid engine balance and remains included in NAV.
        _allocateDeposit(adapter0, token0, received0);
        _allocateDeposit(adapter1, token1, received1);

        (uint160 currentSqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
        _assertPoolSpotNearMark(price0, price1, currentSqrtPriceX96);
        // Compare both NAVs at the post-callback spot so a permitted spot move is not attributed to the deposit.
        uint256 navBefore = _navFrom(
            assets0Before, assets1Before, liquidityBefore, price0, price1, currentSqrtPriceX96
        );
        uint256 navAfter = _navAt(price0, price1, currentSqrtPriceX96);
        if (navAfter < navBefore) revert InvalidConfiguration();
        uint256 contribution = navAfter - navBefore;
        if (supplyBefore == 0) {
            if (contribution < minInitialContribution) revert InitialContributionTooSmall();
            sharesMinted = MWMarketShareMath.sharesForBootstrap(navAfter, quoteDecimals);
        } else {
            // Holder-favourable entry (self-audit ENGINE-01): exits are pro-rata in kind, so pricing an
            // entry at the mark alone lets a deposit→withdraw round trip take the mark–spot gap from
            // existing holders. Value the contribution at min(mark, spot) and existing NAV at
            // max(mark, spot). Round the non-quote spot price up ONLY for existing holdings:
            // its WAD floor otherwise understates backing and over-issues shares even at mark == spot.
            (uint256 spot0, uint256 spot1) = _spotPrices(currentSqrtPriceX96);
            uint256 navBeforeSpot = _navFrom(
                assets0Before, assets1Before, liquidityBefore, spot0, spot1, currentSqrtPriceX96
            );
            uint256 contributionSpot = _navAt(spot0, spot1, currentSqrtPriceX96) - navBeforeSpot;
            // A difference of floored NAVs can credit old rounding dust. Never recognize more
            // than the incoming tokens themselves are worth at the floored spot price.
            contributionSpot = Math.min(contributionSpot, _value0(received0, spot0) + _value1(received1, spot1));
            // quoteValue floors twice. The first error is magnified by the second sqrt ratio:
            // total error < ratio + 1, hence floor(ratio) + 2 is a strict upper bound.
            // The probe is <= 1e36 and the price ratio < 2**128, so this cannot overflow.
            unchecked {
                if (quoteIsToken0) spot1 += (uint256(1) << 96) / currentSqrtPriceX96 + 2;
                else spot0 += currentSqrtPriceX96 / (uint256(1) << 96) + 2;
            }
            navBeforeSpot = _navFrom(
                assets0Before, assets1Before, liquidityBefore, spot0, spot1, currentSqrtPriceX96
            );
            sharesMinted = MWMarketShareMath.sharesForDeposit(
                Math.min(contribution, contributionSpot),
                Math.max(navBefore, navBeforeSpot),
                supplyBefore
            );
        }
        if (sharesMinted < minSharesOut) revert ZeroShares();
        if (navAfter > principalCap) revert PrincipalCapExceeded();
        _mint(msg.sender, sharesMinted);
        _checkReserve(msg.sender);
        emit Deposited(msg.sender, received0, received1, sharesMinted);
    }

    /// @notice Move raw idle assets into their dedicated, verified yield adapters.
    function allocateIdle(uint256 amount0, uint256 amount1) external onlyOwnerOrSelf nonReentrant whenNotPaused {
        _requireActivated();
        _beforePositionChange();
        if (amount0 == 0 && amount1 == 0) revert ZeroAmount();
        _collectFees();
        if (amount0 != 0) _supplyToAdapter(adapter0, token0, amount0);
        if (amount1 != 0) _supplyToAdapter(adapter1, token1, amount1);
        emit IdleAllocated(amount0, amount1);
    }

    /// @notice Recall adapter assets into idle balances without requiring an LP deployment.
    /// @dev Kept separate from `deployLiquidity`: recall remains useful when the LP cap is full or
    ///      pool conditions make a new position undesirable. Owner or configured keeper only (self-audit
    ///      ENGINE-02: a public recall let anyone grief adapter yield); withdrawals recall their own exit
    ///      shares. Not pause-gated so adapters can be de-risked during an incident. Recall moves value
    ///      only into the engine, so the keeper calls it directly without the module's rate limits.
    function recallIdle(uint256 amount0, uint256 amount1)
        external
        nonReentrant
        returns (uint256 received0, uint256 received1)
    {
        uint256 keeperWord;
        bytes32 keeperSlot = KEEPER_SLOT; // the lifecycle module's KeeperStorage.keeperAddress
        assembly ("memory-safe") { keeperWord := sload(keeperSlot) }
        if (msg.sender != address(this) && msg.sender != address(uint160(keeperWord))) _checkOwner();
        _requireActivated();
        _beforePositionChange();
        if (amount0 == 0 && amount1 == 0) revert ZeroAmount();
        if (amount0 != 0) received0 = _recallFromAdapter(adapter0, token0, amount0);
        if (amount1 != 0) received1 = _recallFromAdapter(adapter1, token1, amount1);
        emit IdleRecalled(received0, received1);
    }

    /// @notice Request best-effort return of adapter assets to this engine for deployment or exits.
    /// @dev Convert a bounded idle balance during the atomic deployment flow. The owner/keeper supplies
    ///      an independent price limit and minimum output; this does not borrow or touch another claim.
    function _swapIdleExactIn(bool zeroForOne, uint256 amountIn, uint256 minAmountOut, uint160 sqrtPriceLimitX96)
        internal
        virtual
        returns (uint256 actualAmountIn, uint256 amountOut)
    {
        _requireActivated();
        if (amountIn == 0 || minAmountOut == 0 || amountIn > uint256(type(int256).max)) revert InvalidSwap();
        IERC20 input = zeroForOne ? token0 : token1;
        if (amountIn > _cash(input)) revert InvalidSwap();
        uint256 inputBefore = input.balanceOf(address(this));
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
        (uint256 price0, uint256 price1) = _readPrices();
        _assertPoolSpotNearMark(price0, price1, sqrtPriceX96);
        if (
            (zeroForOne && (sqrtPriceLimitX96 >= sqrtPriceX96 || sqrtPriceLimitX96 <= TickMath.MIN_SQRT_PRICE))
                || (!zeroForOne && (sqrtPriceLimitX96 <= sqrtPriceX96 || sqrtPriceLimitX96 >= TickMath.MAX_SQRT_PRICE))
        ) revert InvalidSwap();

        bytes memory result = _executeUnlock(
            abi.encode(UnlockAction.Swap, zeroForOne, amountIn, sqrtPriceLimitX96)
        );
        amountOut = abi.decode(result, (uint256));
        uint256 inputAfter = input.balanceOf(address(this));
        if (inputAfter > inputBefore) revert InvalidSwap();
        actualAmountIn = inputBefore - inputAfter;
        if (actualAmountIn == 0 || actualAmountIn > amountIn || amountOut < minAmountOut) revert InvalidSwap();
        emit IdleSwapped(zeroForOne, actualAmountIn, amountOut, sqrtPriceLimitX96);
    }

    /// @notice Optionally recall, price-limit swap, and deploy idle assets in one atomic owner operation.
    /// @dev Set recall amounts to zero to use existing idle balances. Set `amountIn` to zero to skip the
    ///      swap; in that case `minAmountOut` and `sqrtPriceLimitX96` must also be zero. A failed later step
    ///      reverts all adapter recalls and swap effects.
    function deployLiquidity(
        uint256 amount0,
        uint256 amount1,
        bool zeroForOne,
        uint256 amountIn,
        uint256 minAmountOut,
        uint160 sqrtPriceLimitX96,
        uint128 minLiquidity
    )
        external
        onlyOwnerOrSelf
        nonReentrant
        whenNotPaused
        returns (uint128 added, uint256 actualAmountIn, uint256 amountOut)
    {
        _requireActivated();
        _beforePositionChange();
        uint256 received0;
        uint256 received1;
        if (amount0 != 0) received0 = _recallFromAdapter(adapter0, token0, amount0);
        if (amount1 != 0) received1 = _recallFromAdapter(adapter1, token1, amount1);
        emit IdleRecalled(received0, received1);
        if (amountIn != 0) {
            (actualAmountIn, amountOut) =
                _swapIdleExactIn(zeroForOne, amountIn, minAmountOut, sqrtPriceLimitX96);
        } else if (minAmountOut != 0 || sqrtPriceLimitX96 != 0) {
            revert InvalidSwap();
        }
        added = _deployLiquidity(minLiquidity);
    }

    function _deployLiquidity(uint128 minLiquidity) private returns (uint128 added) {
        _requireActivated();
        if (minLiquidity == 0) revert ZeroAmount();
        _collectFees();
        (uint256 price0, uint256 price1) = _readPrices();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
        _assertPoolSpotNearMark(price0, price1, sqrtPriceX96);
        uint256 navBefore = _navAt(price0, price1, sqrtPriceX96);
        if (navBefore > principalCap) revert PrincipalCapExceeded();

        uint256 lpValue = _totalPositionValue(price0, price1, sqrtPriceX96);
        uint256 lpCap = Math.mulDiv(navBefore, maxPositionBps, BPS);
        if (lpValue >= lpCap) revert PositionCapExceeded();
        uint256 room = lpCap - lpValue;
        uint256 idle0 = _cash(token0);
        uint256 idle1 = _cash(token1);
        uint256 idleValue = _value0(idle0, price0) + _value1(idle1, price1);
        if (idleValue == 0) revert InsufficientLiquidity();

        uint256 deployValue = room < idleValue ? room : idleValue;
        uint256 max0 = Math.mulDiv(idle0, deployValue, idleValue);
        uint256 max1 = Math.mulDiv(idle1, deployValue, idleValue);
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(tickUpper);
        added = MWV4PositionMath.liquidityForAmounts(sqrtPriceX96, sqrtA, sqrtB, max0, max1);
        if (
            added < minLiquidity || added == 0
                || added > uint128(type(int128).max) - positionLiquidity
        ) revert InsufficientLiquidity();
        bytes memory result = _executeUnlock(
            abi.encode(UnlockAction.Add, int128(uint128(added)), max0, max1)
        );
        (uint256 used0, uint256 used1) = abi.decode(result, (uint256, uint256));
        (uint160 postAddSqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
        _assertPoolSpotNearMark(price0, price1, postAddSqrtPriceX96);
        uint256 navAfter = _navAt(price0, price1, postAddSqrtPriceX96);
        if (navAfter > principalCap) revert PrincipalCapExceeded();
        if (
            _totalPositionValue(price0, price1, postAddSqrtPriceX96)
                > Math.mulDiv(navAfter, maxPositionBps, BPS)
        ) {
            revert PositionCapExceeded();
        }
        emit LiquidityDeployed(added, used0, used1);
    }

    /// @notice Collect accrued PoolManager fees into the portfolio so the next share change prices them once.
    function harvest() external nonReentrant returns (uint256 amount0, uint256 amount1) {
        _requireActivated();
        _beforePositionChange();
        (amount0, amount1) = _collectFees();
        emit FeesCollected(amount0, amount1);
    }

    /// @notice Move the existing market position to a same-width range around spot when it nears an edge.
    /// @dev Permissionless, bounded, and atomic: the old range is removed and the same engine-owned
    ///      portfolio claim is reallocated to a new range before the unlock completes. PoolManager keys
    ///      differ because ticks differ; no shares, claim owners, or settlement rights change. Any failed
    ///      add reverts the removal and preserves the old range.
    function recenter(uint128 minLiquidity) external virtual nonReentrant whenNotPaused {
        _requireActivated();
        _beforePositionChange();
        uint256 unlockSlot;
        uint256 recenterSlot;
        assembly ("memory-safe") {
            unlockSlot := _activeUnlockHash.slot
            recenterSlot := lastRecenterAt.slot
        }
        _delegateLifecycle(abi.encodeCall(MintwareMarketLifecycleModule.recenter, (minLiquidity, unlockSlot, recenterSlot)));
    }

    /// @notice Redeem a pro-rata portion of the portfolio in kind, retaining shares for any undelivered value.
    /// @dev Readable recall shortfalls retain shares for unpaid value. Unreadable adapters select
    ///      complete quantity delivery (including source shares), burning the request without a price.
    ///      Floors favour remaining holders; incomplete quantity delivery rolls back the whole exit.
    function withdraw(uint256 shares, address recipient, uint256 minAmount0, uint256 minAmount1)
        external
        nonReentrant
        returns (uint256 burned, uint256 amount0Out, uint256 amount1Out)
    {
        _requireActivated();
        _beforeShareChange();
        if (recipient == address(0)) revert InvalidRecipient();
        uint256 supplyBefore = totalSupply();
        if (shares == 0 || shares > balanceOf(msg.sender) || shares > supplyBefore) revert ZeroShares();
        _collectFees();
        bool recovery;
        (recovery, amount0Out, amount1Out) = abi.decode(
            _delegateLifecycle(abi.encodeCall(MintwareMarketLifecycleModule.quantityExit, (shares, supplyBefore, recipient))),
            (bool, uint256, uint256)
        );
        if (recovery) burned = shares;
        else (burned, amount0Out, amount1Out) = _withdrawPriced(shares, supplyBefore, recipient);
        if (amount0Out < minAmount0 || amount1Out < minAmount1) revert ExitMinimumNotMet();
        _burn(msg.sender, burned);
        emit Withdrawn(msg.sender, recipient, burned, amount0Out, amount1Out);
    }

    function _withdrawPriced(uint256 shares, uint256 supplyBefore, address recipient)
        private returns (uint256 burned, uint256 amount0Out, uint256 amount1Out)
    {
        uint256 price0;
        uint256 price1;
        bool markAvailable;
        try this.readPricesForExit() returns (uint256 exitPrice0, uint256 exitPrice1) {
            price0 = exitPrice0;
            price1 = exitPrice1;
            markAvailable = true;
        } catch {
            // Complete pro-rata delivery does not need a mark; incomplete delivery does.
        }
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
        uint256 idle0 = _cash(token0);
        uint256 idle1 = _cash(token1);
        uint256 adapterAssets0 = _adapterAssets(adapter0);
        uint256 adapterAssets1 = _adapterAssets(adapter1);
        uint128 liquidityBefore = positionLiquidity;
        uint256 feeBefore0 = feesOwed0;
        uint256 feeBefore1 = feesOwed1;

        uint256 requestedIdle0 = Math.mulDiv(idle0, shares, supplyBefore);
        uint256 requestedIdle1 = Math.mulDiv(idle1, shares, supplyBefore);
        uint256 requestedAdapter0 = Math.mulDiv(adapterAssets0, shares, supplyBefore);
        uint256 requestedAdapter1 = Math.mulDiv(adapterAssets1, shares, supplyBefore);
        uint128 requestedLiquidity = uint128(Math.mulDiv(liquidityBefore, shares, supplyBefore));

        bool complete = _withdrawalFullyDeliverable(shares, supplyBefore);
        uint256 lpReceived0;
        uint256 lpReceived1;
        if (requestedLiquidity != 0) {
            try this.removeLiquidityForExit(requestedLiquidity) returns (uint256 received0, uint256 received1) {
                lpReceived0 = received0;
                lpReceived1 = received1;
            } catch {
                complete = false;
            }
        }

        uint256 adapterReceived0;
        uint256 adapterReceived1;
        bool bucketComplete;
        (adapterReceived0, bucketComplete) = _recallExitBucket(adapter0, token0, requestedAdapter0);
        if (!bucketComplete) complete = false;
        (adapterReceived1, bucketComplete) = _recallExitBucket(adapter1, token1, requestedAdapter1);
        if (!bucketComplete) complete = false;

        uint256 payout0 = Math.min(requestedIdle0 + adapterReceived0 + lpReceived0, _cash(token0));
        uint256 payout1 = Math.min(requestedIdle1 + adapterReceived1 + lpReceived1, _cash(token1));

        // Recalls may crystallize additional yield after a partially liquid harvest. All
        // holders share that fee before sizing the exiting holder's pro-rata entitlement.
        uint256 portfolio0 = idle0 + adapterAssets0 - (feesOwed0 - feeBefore0);
        uint256 portfolio1 = idle1 + adapterAssets1 - (feesOwed1 - feeBefore1);
        uint256 navBefore = markAvailable
            ? _navFrom(portfolio0, portfolio1, liquidityBefore, price0, price1, sqrtPriceX96)
            : 0;
        if (liquidityBefore != 0) {
            (uint256 lpOwed0, uint256 lpOwed1) = MWV4PositionMath.amountsForLiquidity(
                sqrtPriceX96, TickMath.getSqrtPriceAtTick(tickLower), TickMath.getSqrtPriceAtTick(tickUpper), liquidityBefore
            );
            portfolio0 += lpOwed0;
            portfolio1 += lpOwed1;
        }
        uint256 owed0 = Math.mulDiv(portfolio0, shares, supplyBefore);
        uint256 owed1 = Math.mulDiv(portfolio1, shares, supplyBefore);
        // A position's rounded token proceeds can exceed the estimated in-kind share by a few units.
        // Cap before transfers so a later failure in the other token cannot strand an overpayment.
        payout0 = Math.min(payout0, owed0);
        payout1 = Math.min(payout1, owed1);
        if ((feesOwed0 != feeBefore0 && payout0 < owed0) || (feesOwed1 != feeBefore1 && payout1 < owed1)) complete = false;
        uint256 fraction = 1e18;
        if (!complete) {
            if (!markAvailable) revert ExitMarkUnavailable();
            _assertPoolSpotNearMark(price0, price1, sqrtPriceX96);
            (uint160 currentSqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
            _assertPoolSpotNearMark(price0, price1, currentSqrtPriceX96);
            if (owed0 != 0) fraction = Math.min(fraction, Math.mulDiv(payout0, 1e18, owed0));
            if (owed1 != 0) fraction = Math.min(fraction, Math.mulDiv(payout1, 1e18, owed1));
            payout0 = Math.mulDiv(owed0, fraction, 1e18);
            payout1 = Math.mulDiv(owed1, fraction, 1e18);
        }
        // Self-audit ENGINE-03: no zero-value probe (it always failed for tokens that reject
        // zero transfers). Each isolated real-amount transfer below detects a frozen recipient;
        // any undelivered leg stays in NAV and the burn is sized from the NAV actually delivered.
        bool recipientIncomplete;
        (amount0Out, bucketComplete) = _payExitBucket(token0, recipient, payout0);
        if (!bucketComplete) recipientIncomplete = true;
        (amount1Out, bucketComplete) = _payExitBucket(token1, recipient, payout1);
        if (!bucketComplete) recipientIncomplete = true;

        if (amount0Out == 0 && amount1Out == 0) revert ZeroAmount();
        burned = shares;
        if (recipientIncomplete) {
            if (!markAvailable) revert ExitMarkUnavailable();
            _assertPoolSpotNearMark(price0, price1, sqrtPriceX96);
            (uint160 currentSqrtPriceX96,,,) = poolManager.getSlot0(poolKey.toId());
            _assertPoolSpotNearMark(price0, price1, currentSqrtPriceX96);
            // Price both snapshots at the same mark and spot. Any undelivered leg remains
            // in NAV and in the holder's shares; ceil charges rounding to the withdrawer.
            uint256 navAfter = _navAt(price0, price1, sqrtPriceX96);
            (burned,) = MWMarketShareMath.sharesForPartialExit(
                shares, navBefore > navAfter ? navBefore - navAfter : 0, navBefore, supplyBefore
            );
        } else if (!complete) {
            burned = Math.mulDiv(shares, fraction, 1e18, Math.Rounding.Ceil);
            if (burned == 0 || burned >= shares) revert MWMarketShareMath.IncompleteExitConsumesRequest();
        }
    }

    /// @notice Isolate LP removal so a failed token/PoolManager delivery does not cancel healthy exit buckets.
    function removeLiquidityForExit(uint128 liquidity) external returns (uint256 received0, uint256 received1) {
        if (msg.sender != address(this)) revert NotSelf();
        if (liquidity == 0 || liquidity > positionLiquidity || liquidity > uint128(type(int128).max)) {
            revert InsufficientLiquidity();
        }
        bytes memory result = _executeUnlock(abi.encode(UnlockAction.Remove, -int128(liquidity)));
        return abi.decode(result, (uint256, uint256));
    }

    /// @notice Isolate a best-effort adapter withdrawal for one exit bucket.
    function recallForExit(IMarketAdapterBinding adapter, IERC20 token, uint256 requested)
        external
        returns (uint256 received)
    {
        if (msg.sender != address(this)) revert NotSelf();
        return _recallFromAdapter(adapter, token, requested);
    }

    /// @notice Isolate recipient transfer so one frozen/restricted token cannot cancel the other payout.
    function payExact(IERC20 token, address recipient, uint256 amount) external {
        if (msg.sender != address(this)) revert NotSelf();
        token.safeTransferExact(recipient, amount);
    }

    /// @dev Self-call boundary so withdraw can proceed with complete pro-rata delivery if the mark is unavailable.
    function readPricesForExit() external view virtual returns (uint256 price0, uint256 price1) {
        if (msg.sender != address(this)) revert NotSelf();
        return _readPrices();
    }

    /// @dev Keep adapter recall failure isolated to its token bucket while measuring actual receipt.
    function _recallExitBucket(IMarketAdapterBinding adapter, IERC20 token, uint256 requested)
        private
        returns (uint256 received, bool complete)
    {
        if (requested == 0) return (0, true);
        bytes4 selector = this.recallForExit.selector;
        bool ok;
        assembly ("memory-safe") {
            let input := mload(0x40)
            mstore(input, selector)
            mstore(add(input, 4), adapter)
            mstore(add(input, 36), token)
            mstore(add(input, 68), requested)
            ok := call(gas(), address(), 0, input, 100, input, 32)
            ok := and(ok, eq(returndatasize(), 32))
            received := mload(input)
        }
        if (!ok) return (0, false);
        complete = received >= requested;
    }

    /// @dev Keep recipient transfer failure isolated to its token bucket.
    function _payExitBucket(IERC20 token, address recipient, uint256 amount)
        private
        returns (uint256 delivered, bool complete)
    {
        if (amount == 0) return (0, true);
        bytes4 selector = this.payExact.selector;
        assembly ("memory-safe") {
            let input := mload(0x40)
            mstore(input, selector)
            mstore(add(input, 4), token)
            mstore(add(input, 36), recipient)
            mstore(add(input, 68), amount)
            complete := call(gas(), address(), 0, input, 100, 0, 0)
        }
        return (complete ? amount : 0, complete);
    }

    function _pauseDurationModule() internal view override returns (address) {
        return address(lifecycleModule);
    }

    /// @notice PoolManager callback for this engine's typed add/remove/fee-collection actions.
    function unlockCallback(bytes calldata data) external virtual returns (bytes memory result) {
        return _unlockCallback(data);
    }

    function _unlockCallback(bytes calldata data) internal returns (bytes memory result) {
        _onlyPoolManager();
        if (_activeUnlockHash == bytes32(0) || keccak256(data) != _activeUnlockHash) revert UnexpectedUnlock();
        UnlockAction action = abi.decode(data, (UnlockAction));
        bytes memory output = _delegateLifecycle(
            abi.encodeCall(
                MintwareMarketLifecycleModule.executeCallback,
                (poolManager, poolKey, tickLower, tickUpper, token0, token1, uint8(action), data, positionLiquidity)
            )
        );
        (positionLiquidity, result) = abi.decode(output, (uint128, bytes));
        if (action == UnlockAction.Recenter) {
            (tickLower, tickUpper,,) = abi.decode(result, (int24, int24, uint256, uint256));
        }
    }

    function _supplyToAdapter(IMarketAdapterBinding adapter, IERC20 token, uint256 amount) private {
        if (amount > _cash(token)) revert InvalidAdapter();
        _adapterMove(adapter, token, amount, true);
    }

    function _adapterMove(IMarketAdapterBinding adapter, IERC20 token, uint256 amount, bool supply)
        private returns (uint256 received)
    {
        bytes memory output = _delegateLifecycle(
            abi.encodeCall(MintwareMarketLifecycleModule.adapterMove, (adapter, token, amount, supply))
        );
        uint256 fee;
        (received, fee) = abi.decode(output, (uint256, uint256));
        if (token == token0) feesOwed0 += fee;
        else feesOwed1 += fee;
    }

    function _allocateDeposit(IMarketAdapterBinding adapter, IERC20 token, uint256 amount) private {
        if (amount == 0) return;
        uint256 capacity = adapter.maxSuppliable();
        uint256 supplied = amount < capacity ? amount : capacity;
        if (supplied != 0) _supplyToAdapter(adapter, token, supplied);
    }

    function _recallFromAdapter(IMarketAdapterBinding adapter, IERC20 token, uint256 amount)
        private
        returns (uint256 received)
    {
        return _adapterMove(adapter, token, amount, false);
    }

    /// @dev Ordinary valuation stays strict; the quantity exit checks readability before this path.
    function _adapterAssets(IMarketAdapterBinding adapter) internal view returns (uint256 assets) {
        bytes4 selector = IYieldAdapter.totalAssets.selector;
        bool ok;
        assembly ("memory-safe") {
            let input := mload(0x40)
            mstore(input, selector)
            ok := staticcall(gas(), adapter, input, 4, input, 32)
            ok := and(ok, eq(returndatasize(), 32))
            assets := mload(input)
        }
        if (!ok) revert AdapterNavUnavailable(address(adapter));
    }

    // Expand the per-leg harvest budget only while retaining 3M for the outer operation.
    // Lower-gas calls retain the original 700k allowance; failed harvests roll back per leg.
    function _harvestAdapter(IMarketAdapterBinding adapter, IERC20 token) private {
        bytes4 selector = this.recallForExit.selector;
        assembly ("memory-safe") {
            let input := mload(0x40)
            mstore(input, selector)
            mstore(add(input, 4), adapter)
            mstore(add(input, 36), token)
            mstore(add(input, 68), 0)
            let budget := 700000
            if gt(gas(), 3700000) { budget := sub(gas(), 3000000) }
            if gt(budget, 5000000) { budget := 5000000 }
            pop(call(budget, address(), 0, input, 100, 0, 0))
        }
    }

    function _collectFees() internal returns (uint256 amount0, uint256 amount1) {
        // Isolate the complete harvest (including its post-withdraw NAV read) for each adapter.
        _harvestAdapter(adapter0, token0);
        _harvestAdapter(adapter1, token1);
        if (positionLiquidity == 0) return (0, 0);
        bytes memory result = _executeUnlock(abi.encode(UnlockAction.Collect));
        (amount0, amount1) = abi.decode(result, (uint256, uint256));
        (uint256 bps, address recipient) = lifecycleModule.feeTerms(policy, address(this));
        uint256 fee0;
        uint256 fee1;
        if (bps <= FEE_CEILING_BPS && recipient != address(0)) {
            fee0 = Math.mulDiv(amount0, bps, BPS);
            fee1 = Math.mulDiv(amount1, bps, BPS);
            feesOwed0 += fee0;
            feesOwed1 += fee1;
        }
        emit TradingFeesCollected(amount0, amount1, fee0, fee1);
    }

    /// @notice Anyone may settle accrued fees to the policy's current recipient.
    /// Failed transfers revert only this claim, preserving both owed balances and LP exits.
    function claimFees() external nonReentrant {
        (, address recipient) = lifecycleModule.feeTerms(policy, address(this));
        if (recipient == address(0)) revert InvalidRecipient();
        uint256 amount0 = feesOwed0;
        uint256 amount1 = feesOwed1;
        feesOwed0 = 0;
        feesOwed1 = 0;
        if (amount0 != 0) token0.safeTransferExact(recipient, amount0);
        if (amount1 != 0) token1.safeTransferExact(recipient, amount1);
        emit FeesClaimed(recipient, amount0, amount1);
    }

    function _cash(IERC20 token) private view returns (uint256) {
        return token.balanceOf(address(this)) - (token == token0 ? feesOwed0 : feesOwed1);
    }

    function _executeUnlock(bytes memory data) internal returns (bytes memory result) {
        if (_activeUnlockHash != bytes32(0)) revert NestedUnlock();
        _activeUnlockHash = keccak256(data);
        result = poolManager.unlock(data);
        delete _activeUnlockHash;
    }

    function _readPrices() internal view virtual returns (uint256 price0, uint256 price1) {
        (uint256 marketPrice,) = MWMarketValuation.freshPriceWad(nonQuoteMark, maxMarkAge);
        if (quoteIsToken0) return (1e18, marketPrice);
        return (marketPrice, 1e18);
    }

    /// @dev WAD prices (same shape as `_readPrices`) implied by the pool spot. One whole non-quote
    ///      token priced at spot: quoteValueRaw(10**d, d, q, p) = p / 10**(18-q), so valuing
    ///      `spotPriceProbe` = 10**(d+18-q) raw units yields a WAD estimate with two staged floors.
    function _spotPrices(uint160 sqrtPriceX96) internal view returns (uint256 price0, uint256 price1) {
        uint256 spot = MWV4PositionMath.quoteValue(spotPriceProbe, sqrtPriceX96, quoteIsToken0);
        return quoteIsToken0 ? (uint256(1e18), spot) : (spot, uint256(1e18));
    }

    function _navAt(uint256 price0, uint256 price1, uint160 sqrtPriceX96) internal view returns (uint256 nav) {
        uint256 assets0 = _cash(token0) + _adapterAssets(adapter0);
        uint256 assets1 = _cash(token1) + _adapterAssets(adapter1);
        return _navFrom(assets0, assets1, positionLiquidity, price0, price1, sqrtPriceX96);
    }

    function _navFrom(
        uint256 assets0,
        uint256 assets1,
        uint128 liquidity,
        uint256 price0,
        uint256 price1,
        uint160 sqrtPriceX96
    ) internal view virtual returns (uint256 nav) {
        if (liquidity != 0) {
            (uint256 lp0, uint256 lp1) = MWV4PositionMath.amountsForLiquidity(
                sqrtPriceX96,
                TickMath.getSqrtPriceAtTick(tickLower),
                TickMath.getSqrtPriceAtTick(tickUpper),
                liquidity
            );
            assets0 += lp0;
            assets1 += lp1;
        }
        nav = _value0(assets0, price0) + _value1(assets1, price1)
            + _additionalNav(price0, price1, sqrtPriceX96);
    }

    function _positionValue(uint256 price0, uint256 price1, uint160 sqrtPriceX96) internal view returns (uint256) {
        if (positionLiquidity == 0) return 0;
        (uint256 amount0, uint256 amount1) = MWV4PositionMath.amountsForLiquidity(
            sqrtPriceX96,
            TickMath.getSqrtPriceAtTick(tickLower),
            TickMath.getSqrtPriceAtTick(tickUpper),
            positionLiquidity
        );
        return _value0(amount0, price0) + _value1(amount1, price1);
    }

    function _totalPositionValue(uint256 price0, uint256 price1, uint160 sqrtPriceX96)
        internal
        view
        returns (uint256)
    {
        return _positionValue(price0, price1, sqrtPriceX96)
            + _additionalPositionValue(price0, price1, sqrtPriceX96);
    }

    function _value0(uint256 amount, uint256 priceWad) internal view returns (uint256) {
        return MWMarketValuation.quoteValueRaw(amount, token0Decimals, quoteDecimals, priceWad);
    }

    function _value1(uint256 amount, uint256 priceWad) internal view returns (uint256) {
        return MWMarketValuation.quoteValueRaw(amount, token1Decimals, quoteDecimals, priceWad);
    }

    /// @dev Compare the V4 spot-implied quote value of one whole non-quote token with its independent mark.
    ///      Both values use quote-token raw units, so token decimal and currency orientation differences
    ///      are handled by the shared valuation helpers rather than by a hand-built sqrt-price ratio.
    function _assertPoolSpotNearMark(uint256 price0, uint256 price1, uint160 sqrtPriceX96) internal view {
        lifecycleModule.assertPoolSpotNearMark(
            quoteIsToken0 ? price1 : price0, sqrtPriceX96, quoteIsToken0,
            quoteIsToken0 ? token1Decimals : token0Decimals, quoteDecimals, maxSpotMarkDeviationBps
        );
    }

    function _beforeShareChange() internal virtual {}

    function _beforePositionChange() internal virtual {}

    function _withdrawalFullyDeliverable(uint256, uint256) internal view virtual returns (bool) {
        return true;
    }

    function _additionalNav(uint256, uint256, uint160) internal view virtual returns (uint256) {
        return 0;
    }

    function _additionalPositionValue(uint256, uint256, uint160) internal view virtual returns (uint256) {
        return 0;
    }

    function _requireActivated() internal view {
        if (!activated) revert NotActivated();
    }
}
