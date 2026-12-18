// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {MWV4PositionMath} from "../lib/MWV4PositionMath.sol";
import {IMarketAdapterBinding} from "../vaults/IMarketAdapterBinding.sol";
import {MintwareOpeningHook} from "./MintwareOpeningHook.sol";
import {MintwareOpeningMarketEngine} from "./MintwareOpeningMarketEngine.sol";

/// @title MintwareMarketOpening
/// @notice One market opening. The team puts up its token at a named price; the community pairs USDC up
///         to a hard cap until the close. At close the market either opens in one transaction (the pool is
///         filled at the named price through the shared engine) or everyone is refunded in full.
///         After opening: community shares are free to leave at any time through the engine; the team's
///         half stays here until `unlocksAt`, with no early release for anyone. Anyone may add later in the
///         pool's current mix through `add`.
/// @dev Simple by design (owner decision, 2026-12-18): no fee redirect, no price tracker, no launch-fee
///      schedule, no minimum-backer count, hard cap rather than pro-rata. Trading fees are shared pro-rata,
///      team included. Exits never touch this contract.
contract MintwareMarketOpening is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    uint64 public constant MIN_LOCK = 90 days;
    /// @notice If the market still has not opened this long after the close, anyone may switch to refunds.
    uint64 public constant REFUND_GRACE = 14 days;
    uint24 public constant POOL_FEE = 10_000; // 1%
    int24 public constant TICK_SPACING = 200;

    enum Phase { Created, Committed, Pairing, Opened, Missed }

    struct Terms {
        address poolManager;
        address token;          // the team's token
        address quote;          // USDC
        address team;
        address admin;          // sets the hook and engine once; can never move funds
        uint160 sqrtPriceX96;   // the named opening price, as a pool price
        uint256 teamTokens;     // tokens the team puts up; sets the cap
        uint256 minFill;        // quote raw units needed to open
        uint256 walletCap;      // most quote one address may pair
        uint64 closesAt;
        uint64 lockSeconds;     // team lock after opening, at least MIN_LOCK
    }

    IPoolManager public immutable poolManager;
    address public immutable token;
    address public immutable quote;
    address public immutable team;
    address public immutable admin;
    uint160 public immutable sqrtPriceX96;
    uint256 public immutable teamTokens;
    uint256 public immutable cap;
    uint256 public immutable minFill;
    uint256 public immutable walletCap;
    uint64 public immutable closesAt;
    uint64 public immutable lockSeconds;
    bool private immutable quoteIs0;

    Phase public phase;
    MintwareOpeningHook public hook;
    MintwareOpeningMarketEngine public engineContract;
    PoolKey private key;

    uint256 public total;                 // quote paired
    mapping(address => uint256) public paid;
    mapping(address => bool) public settled;

    uint256 public communityShares;
    uint256 public teamShares;
    uint64 public unlocksAt;
    bool public teamCommitted;
    bool public teamSettled;

    event HookSet(address hook);
    event Committed(uint256 teamTokens, uint160 sqrtPriceX96);
    event EngineSet(address engine);
    event Paired(address indexed backer, uint256 amount);
    event Opened(uint256 matched, uint256 teamUsed, uint256 shares, uint64 unlocksAt);
    event Missed(uint256 total);
    event Refunded(address indexed who, uint256 amount);
    event SharesClaimed(address indexed who, uint256 shares);
    event Added(address indexed who, uint256 quoteIn, uint256 tokenIn, uint256 shares);

    error InvalidTerms();
    error NotAdmin();
    error NotTeam();
    error WrongPhase();
    error AlreadySet();
    error BadHook();
    error BadEngine();
    error Closed();
    error NotClosable();
    error CapReached();
    error WalletCapExceeded();
    error ZeroAmount();
    error ExactTransferRequired();
    error NothingToClaim();
    error StillLocked();
    error TokenInAboveMax();
    error SharesBelowMin();

    constructor(Terms memory t) {
        if (
            t.poolManager == address(0) || t.token == address(0) || t.quote == address(0) || t.token == t.quote
                || t.team == address(0) || t.admin == address(0) || t.teamTokens == 0 || t.minFill == 0
                || t.walletCap == 0 || t.closesAt <= block.timestamp || t.lockSeconds < MIN_LOCK
                || t.sqrtPriceX96 < TickMath.MIN_SQRT_PRICE || t.sqrtPriceX96 >= TickMath.MAX_SQRT_PRICE
        ) revert InvalidTerms();
        poolManager = IPoolManager(t.poolManager);
        token = t.token;
        quote = t.quote;
        team = t.team;
        admin = t.admin;
        sqrtPriceX96 = t.sqrtPriceX96;
        teamTokens = t.teamTokens;
        minFill = t.minFill;
        walletCap = t.walletCap;
        closesAt = t.closesAt;
        lockSeconds = t.lockSeconds;
        quoteIs0 = t.quote < t.token;
        cap = MWV4PositionMath.quoteValue(t.teamTokens, t.sqrtPriceX96, quoteIs0);
        if (cap == 0 || t.minFill > cap) revert InvalidTerms();
    }

    // ── views the hook and engine read ─────────────────────────────────────────

    function poolKey() public view returns (PoolKey memory) { return key; }

    function opened() external view returns (bool) { return phase == Phase.Opened; }

    function engine() external view returns (address) { return address(engineContract); }

    // ── setup ──────────────────────────────────────────────────────────────────

    /// @notice Bind the pool's hook once, before the team commits.
    function setHook(MintwareOpeningHook hook_) external {
        if (msg.sender != admin) revert NotAdmin();
        if (address(hook) != address(0)) revert AlreadySet();
        if (address(hook_.opening()) != address(this) || hook_.poolManager() != poolManager) revert BadHook();
        hook = hook_;
        (address c0, address c1) = quoteIs0 ? (quote, token) : (token, quote);
        key = PoolKey(Currency.wrap(c0), Currency.wrap(c1), POOL_FEE, TICK_SPACING, IHooks(address(hook_)));
        emit HookSet(address(hook_));
    }

    /// @notice The team puts up its tokens; the pool is created at the named price in the same transaction.
    /// @dev The hook refuses every other initializer, so nobody can create this pool first at another price.
    function commit() external nonReentrant {
        if (msg.sender != team) revert NotTeam();
        if (phase != Phase.Created || address(hook) == address(0)) revert WrongPhase();
        if (block.timestamp >= closesAt) revert Closed();
        _pullExact(token, msg.sender, teamTokens);
        phase = Phase.Committed;
        teamCommitted = true;
        poolManager.initialize(key, sqrtPriceX96);
        emit Committed(teamTokens, sqrtPriceX96);
    }

    /// @notice Bind the engine once, after the pool exists and before anyone pairs. Backers can see the
    ///         engine before they send money; it can never be changed.
    function setEngine(MintwareOpeningMarketEngine engine_, address adapter0, address adapter1, address guardian)
        external
    {
        if (msg.sender != admin) revert NotAdmin();
        if (phase != Phase.Committed) revert WrongPhase();
        if (block.timestamp >= closesAt) revert Closed();
        if (
            engine_.opening() != address(this) || engine_.owner() != address(this)
                || address(engine_.nonQuoteMark()) != address(hook)
                || address(engine_.quoteAsset()) != quote || engine_.totalSupply() != 0
                || engine_.tickLower() != TickMath.minUsableTick(TICK_SPACING)
                || engine_.tickUpper() != TickMath.maxUsableTick(TICK_SPACING)
        ) revert BadEngine();
        engineContract = engine_;
        engine_.configureAdapters(adapter0, adapter1);
        engine_.activate();
        engine_.setGuardian(guardian);
        phase = Phase.Pairing;
        emit EngineSet(address(engine_));
    }

    // ── pairing ────────────────────────────────────────────────────────────────

    /// @notice Pair USDC until the close. Takes only what fits under the cap and this wallet's limit.
    function pair(uint256 amount) external nonReentrant returns (uint256 taken) {
        if (phase != Phase.Pairing) revert WrongPhase();
        if (block.timestamp >= closesAt) revert Closed();
        if (amount == 0) revert ZeroAmount();
        uint256 room = cap - total;
        if (room == 0) revert CapReached();
        taken = Math.min(amount, room);
        if (paid[msg.sender] + taken > walletCap) revert WalletCapExceeded();
        _pullExact(quote, msg.sender, taken);
        paid[msg.sender] += taken;
        total += taken;
        emit Paired(msg.sender, taken);
    }

    // ── close ──────────────────────────────────────────────────────────────────

    /// @notice Anyone may close after `closesAt`, or as soon as the cap is reached.
    function close() external nonReentrant {
        bool due = block.timestamp >= closesAt || (phase == Phase.Pairing && total == cap);
        if (!due || (phase != Phase.Committed && phase != Phase.Pairing && phase != Phase.Created)) revert NotClosable();
        if (phase != Phase.Pairing || total < minFill) {
            phase = Phase.Missed;
            emit Missed(total);
            return;
        }
        _open();
    }

    /// @notice Way out if opening keeps failing (for example the engine is paused at the close): once
    ///         `REFUND_GRACE` has passed after `closesAt` without an opening, anyone may switch to refunds.
    /// @dev Not a try/catch fallback inside `close`: a caller could starve the open of gas to force refunds.
    function abandon() external nonReentrant {
        if (phase != Phase.Pairing && phase != Phase.Committed) revert WrongPhase();
        if (block.timestamp < uint256(closesAt) + REFUND_GRACE) revert NotClosable();
        phase = Phase.Missed;
        emit Missed(total);
    }

    function _open() private {
        MintwareOpeningMarketEngine e = engineContract;
        uint256 matched = total;
        uint256 teamUsed = matched == cap
            ? teamTokens
            : Math.min(MWV4PositionMath.quoteValue(matched, sqrtPriceX96, !quoteIs0), teamTokens);
        (uint256 amount0, uint256 amount1) = quoteIs0 ? (matched, teamUsed) : (teamUsed, matched);

        phase = Phase.Opened;
        unlocksAt = uint64(block.timestamp) + lockSeconds;

        IERC20(quote).forceApprove(address(e), matched);
        IERC20(token).forceApprove(address(e), teamUsed);
        uint256 shares = e.deposit(amount0, amount1, 1);
        _deployIdle(e, true);

        // Split by value at the opening price: the team's tokens and the community's USDC.
        uint256 teamValue = MWV4PositionMath.quoteValue(teamUsed, sqrtPriceX96, quoteIs0);
        teamShares = Math.mulDiv(shares, teamValue, teamValue + matched);
        communityShares = shares - teamShares;

        if (teamUsed < teamTokens) IERC20(token).safeTransfer(team, teamTokens - teamUsed);
        emit Opened(matched, teamUsed, shares, unlocksAt);
    }

    // ── after the close ────────────────────────────────────────────────────────

    /// @notice A backer's settlement: their share of the market if it opened, or a full refund if not.
    function claim() external nonReentrant {
        uint256 amount = paid[msg.sender];
        if (amount == 0 || settled[msg.sender]) revert NothingToClaim();
        settled[msg.sender] = true;
        if (phase == Phase.Missed) {
            IERC20(quote).safeTransfer(msg.sender, amount);
            emit Refunded(msg.sender, amount);
        } else if (phase == Phase.Opened) {
            uint256 shares = Math.mulDiv(communityShares, amount, total);
            IERC20(address(engineContract)).safeTransfer(msg.sender, shares);
            emit SharesClaimed(msg.sender, shares);
        } else {
            revert WrongPhase();
        }
    }

    /// @notice The team's settlement: its tokens back if the market did not open, or its locked shares
    ///         once `unlocksAt` has passed. No other path releases them.
    function claimTeam() external nonReentrant {
        if (msg.sender != team) revert NotTeam();
        if (teamSettled || !teamCommitted) revert NothingToClaim();
        if (phase == Phase.Missed) {
            teamSettled = true;
            IERC20(token).safeTransfer(team, teamTokens);
            emit Refunded(team, teamTokens);
        } else if (phase == Phase.Opened) {
            if (block.timestamp < unlocksAt) revert StillLocked();
            teamSettled = true;
            IERC20(address(engineContract)).safeTransfer(team, teamShares);
            emit SharesClaimed(team, teamShares);
        } else {
            revert WrongPhase();
        }
    }

    /// @notice Add to an open market in the pool's current mix. The caller names the USDC amount and the
    ///         most of the token they will put in; the share count does not depend on the pool price.
    function add(uint256 quoteIn, uint256 maxTokenIn, uint256 minShares)
        external
        nonReentrant
        returns (uint256 tokenIn, uint256 shares)
    {
        if (phase != Phase.Opened) revert WrongPhase();
        if (quoteIn == 0) revert ZeroAmount();
        MintwareOpeningMarketEngine e = engineContract;
        e.harvest();
        (uint256 hQuote, uint256 hToken) = _holdings(e);
        tokenIn = Math.mulDiv(quoteIn, hToken, hQuote, Math.Rounding.Ceil);
        if (tokenIn > maxTokenIn) revert TokenInAboveMax();
        _pullExact(quote, msg.sender, quoteIn);
        if (tokenIn != 0) _pullExact(token, msg.sender, tokenIn);
        IERC20(quote).forceApprove(address(e), quoteIn);
        IERC20(token).forceApprove(address(e), tokenIn);
        (uint256 amount0, uint256 amount1) = quoteIs0 ? (quoteIn, tokenIn) : (tokenIn, quoteIn);
        shares = e.deposit(amount0, amount1, 1);
        if (shares < minShares) revert SharesBelowMin();
        _deployIdle(e, false);
        IERC20(address(e)).safeTransfer(msg.sender, shares);
        emit Added(msg.sender, quoteIn, tokenIn, shares);
    }

    /// @notice What the engine holds of each token right now, including its position at pool spot.
    function holdings() external view returns (uint256 quoteHeld, uint256 tokenHeld) {
        return _holdings(engineContract);
    }

    // ── internals ──────────────────────────────────────────────────────────────

    function _holdings(MintwareOpeningMarketEngine e) private view returns (uint256 hQuote, uint256 hToken) {
        uint256 h0 = IERC20(address(e.token0())).balanceOf(address(e)) - e.feesOwed0()
            + IMarketAdapterBinding(address(e.adapter0())).totalAssets();
        uint256 h1 = IERC20(address(e.token1())).balanceOf(address(e)) - e.feesOwed1()
            + IMarketAdapterBinding(address(e.adapter1())).totalAssets();
        uint128 liquidity = e.positionLiquidity();
        if (liquidity != 0) {
            (uint160 spot,,,) = poolManager.getSlot0(key.toId());
            (uint256 p0, uint256 p1) = MWV4PositionMath.amountsForLiquidity(
                spot, TickMath.getSqrtPriceAtTick(e.tickLower()), TickMath.getSqrtPriceAtTick(e.tickUpper()), liquidity
            );
            h0 += p0;
            h1 += p1;
        }
        (hQuote, hToken) = quoteIs0 ? (h0, h1) : (h1, h0);
        if (hQuote == 0) revert ZeroAmount();
    }

    /// @dev Move everything the engine holds idle into the position. At the opening this must succeed;
    ///      for later adds a failure (e.g. dust too small to mint liquidity) leaves it idle, still in NAV.
    function _deployIdle(MintwareOpeningMarketEngine e, bool required) private {
        uint256 r0 = IMarketAdapterBinding(address(e.adapter0())).totalAssets();
        uint256 r1 = IMarketAdapterBinding(address(e.adapter1())).totalAssets();
        if (required) {
            e.deployLiquidity(r0, r1, false, 0, 0, 0, 1);
        } else {
            try e.deployLiquidity(r0, r1, false, 0, 0, 0, 1) {} catch {}
        }
    }

    function _pullExact(address asset, address from, uint256 amount) private {
        uint256 before = IERC20(asset).balanceOf(address(this));
        IERC20(asset).safeTransferFrom(from, address(this), amount);
        if (IERC20(asset).balanceOf(address(this)) - before != amount) revert ExactTransferRequired();
    }
}
