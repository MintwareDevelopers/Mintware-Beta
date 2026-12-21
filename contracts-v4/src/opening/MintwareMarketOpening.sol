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
/// @notice Deadline-based pro-rata opening, in-kind engine shares, and a community-only trading-fee lock.
/// @dev Team shares stay here for at least 90 days. The hook escrows lock-period fees as PoolManager
/// claims; plain fees follow shares, and the team's portion goes only to retained initial positions.
/// Both indices checkpoint before every share change. Exits use Core.
contract MintwareMarketOpening is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    uint64 public constant MIN_LOCK = 90 days;
    /// @notice If the market still has not opened this long after the close, anyone may switch to refunds.
    uint64 public constant REFUND_GRACE = 14 days;
    uint64 public constant GUARDIAN_TIMEOUT = 1 days;
    uint256 private constant Q128 = 1 << 128;
    uint256 public constant CLOSE_BATCH = 100;
    uint24 public constant POOL_FEE = 10_000; // 1%
    int24 public constant TICK_SPACING = 200;

    enum Phase { Created, Committed, Pairing, Opened, Missed }

    struct Terms {
        address poolManager;
        address token;          // the team's token
        address quote;          // USDC
        address team;
        address admin;          // binds setup; may timelock the hook's one-way outside mark; never moves funds
        uint160 sqrtPriceX96;   // the named opening price, as a pool price
        uint256 teamTokens;     // tokens the team puts up; sets the cap
        uint256 minFill;        // quote raw units needed to open
        uint256 walletCap;      // most quote one address may pair
        uint64 closesAt;
        uint64 lockSeconds;     // team lock after opening, at least MIN_LOCK
        bytes32[] adapterCodehashes; // immutable allowlist, including token-specific runtime immutables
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

    mapping(bytes32 => bool) public allowedAdapterCodehash;
    address public openingGuardian;
    address[] public backers;
    uint256 public closeCursor;
    uint256 public totalFilled;
    uint256 public total;                 // quote committed, may exceed cap
    mapping(address => uint256) public paid;
    mapping(address => bool) public settled;
    mapping(address => bool) public refunded;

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
    error BadPolicy();
    error PrincipalMustBeUncapped();
    error InitialContributionTooHigh();
    error PositionMustBeFullRange();
    error AdapterNotAllowed(address adapter);
    error NotHookOrEngine();
    error PauseNotExpired();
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
        if (cap == 0 || t.minFill > cap || t.adapterCodehashes.length == 0) revert InvalidTerms();
        for (uint256 i; i < t.adapterCodehashes.length; ++i) {
            if (t.adapterCodehashes[i] == bytes32(0)) revert InvalidTerms();
            allowedAdapterCodehash[t.adapterCodehashes[i]] = true;
        }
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
        (uint256 minimum, uint256 principal, uint16 positionBps) = engine_.openingLimits();
        (uint256 feeBps,) = engine_.policy().feeTerms(address(engine_));
        (, uint256 pendingFee, uint256 feeEta) = engine_.policy().settings(address(engine_), 0);
        if (engine_.policy().owner() != address(this) && (feeBps != 0 || (feeEta != 0 && pendingFee != 0))) {
            revert BadPolicy();
        }
        // Donations count in NAV at both deposit and deployment. No finite bound can guarantee opening.
        if (principal != type(uint256).max) revert PrincipalMustBeUncapped();
        if (minimum > minFill) revert InitialContributionTooHigh();
        if (positionBps != 10_000) revert PositionMustBeFullRange();
        if (adapter0.code.length == 0 || !allowedAdapterCodehash[adapter0.codehash]) revert AdapterNotAllowed(adapter0);
        if (adapter1.code.length == 0 || !allowedAdapterCodehash[adapter1.codehash]) revert AdapterNotAllowed(adapter1);
        engineContract = engine_;
        engine_.configureAdapters(adapter0, adapter1);
        engine_.activate();
        // No outside pause authority until the open succeeds.
        engine_.setGuardian(address(0));
        engine_.setMaxPauseDuration(GUARDIAN_TIMEOUT);
        openingGuardian = guardian;
        phase = Phase.Pairing;
        emit EngineSet(address(engine_));
    }

    // ── pairing ────────────────────────────────────────────────────────────────

    /// @notice Commit USDC until the deadline, subject only to the per-wallet limit.
    function pair(uint256 amount) external nonReentrant returns (uint256 taken) {
        if (phase != Phase.Pairing) revert WrongPhase();
        if (block.timestamp >= closesAt) revert Closed();
        if (amount == 0) revert ZeroAmount();
        taken = amount;
        if (paid[msg.sender] + taken > walletCap) revert WalletCapExceeded();
        _pullExact(quote, msg.sender, taken);
        if (paid[msg.sender] == 0) backers.push(msg.sender);
        paid[msg.sender] += taken;
        total += taken;
        emit Paired(msg.sender, taken);
    }

    // ── close ──────────────────────────────────────────────────────────────────

    /// @notice Anyone closes after the deadline. Oversubscribed fills are summed in bounded batches;
    /// repeat until opened. Summing the individually rounded fills leaves every refund fully funded.
    function close() external nonReentrant {
        bool due = block.timestamp >= closesAt;
        if (!due || (phase != Phase.Committed && phase != Phase.Pairing && phase != Phase.Created)) revert NotClosable();
        if (phase != Phase.Pairing || total < minFill) {
            phase = Phase.Missed;
            emit Missed(total);
            return;
        }
        if (total <= cap) {
            totalFilled = total;
        } else {
            uint256 end = Math.min(closeCursor + CLOSE_BATCH, backers.length);
            for (uint256 i = closeCursor; i < end; ++i) totalFilled += filled(backers[i]);
            closeCursor = end;
            if (end != backers.length) return;
        }
        if (totalFilled < minFill) {
            phase = Phase.Missed;
            emit Missed(total);
            return;
        }
        _open();
    }

    function filled(address backer) public view returns (uint256) {
        if (phase == Phase.Missed) return 0;
        return total <= cap ? paid[backer] : Math.mulDiv(paid[backer], cap, total);
    }

    /// @notice Way out if opening keeps failing for a reason other than a guardian pause: once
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
        uint256 matched = totalFilled;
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
        initialSharesRemaining = communityShares;

        if (teamUsed < teamTokens) IERC20(token).safeTransfer(team, teamTokens - teamUsed);
        emit Opened(matched, teamUsed, shares, unlocksAt);
    }

    // ── after the close ────────────────────────────────────────────────────────

    /// @notice A backer's settlement: their share of the market if it opened, or a full refund if not.
    function claim() external nonReentrant {
        uint256 amount = paid[msg.sender];
        if (amount == 0 || settled[msg.sender]) revert NothingToClaim();
        settled[msg.sender] = true;
        if (phase == Phase.Opened) {
            uint256 fill = filled(msg.sender);
            uint256 shares = Math.mulDiv(communityShares, fill, totalFilled);
            IERC20(address(engineContract)).safeTransfer(msg.sender, shares);
            // Unclaimed initial shares participated from the start, exactly like claimed shares.
            _creditReward(rewards[msg.sender], shares, feeIndex0, feeIndex1);
            _creditReward(rewards[msg.sender], shares, bonusIndex0, bonusIndex1);
            initialPositions[msg.sender].shares = shares;
            emit SharesClaimed(msg.sender, shares);
        } else if (phase != Phase.Missed) {
            revert WrongPhase();
        }
        _claimRefund(msg.sender);
    }

    /// @notice Claim USDC independently of share delivery. Does not settle or forfeit initial shares.
    function claimRefund() external nonReentrant returns (uint256 amount) {
        if (phase != Phase.Opened && phase != Phase.Missed) revert WrongPhase();
        amount = _claimRefund(msg.sender);
        if (amount == 0) revert NothingToClaim();
    }

    function _claimRefund(address who) private returns (uint256 amount) {
        if (refunded[who]) return 0;
        amount = phase == Phase.Missed ? paid[who] : paid[who] - filled(who);
        refunded[who] = true;
        if (amount != 0) {
            IERC20(quote).safeTransfer(who, amount);
            emit Refunded(who, amount);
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
    ///         most of the token they will put in. After the hook switches to an outside mark, the
    ///         engine's conservative mark/spot valuation and freshness/band checks still apply.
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

    /// @notice One post-open emergency pause. Consuming the authority prevents repeated auto-heal vetoes.
    function pauseEngine() external {
        if (phase != Phase.Opened || msg.sender != openingGuardian) revert NotAdmin();
        openingGuardian = address(0);
        engineContract.pause();
    }

    /// @notice After one day anyone can resume. The guardian's one pause has already been consumed.
    function resumeEngine() external {
        MintwareOpeningMarketEngine e = engineContract;
        if (phase != Phase.Opened || !e.paused() || block.timestamp < e.pausedAt() + GUARDIAN_TIMEOUT) {
            revert PauseNotExpired();
        }
        e.setGuardian(address(0));
        e.unpause();
    }

    // Trading fees are separate in-kind claims, never part of the locked team's NAV.
    struct Reward {
        uint256 index0;
        uint256 index1;
        uint256 owed0;
        uint256 owed1;
        uint256 remainder0;
        uint256 remainder1;
    }
    mapping(address => Reward) public rewards;
    struct InitialPosition {
        uint256 shares;
        uint256 index0;
        uint256 index1;
    }
    mapping(address => InitialPosition) public initialPositions;
    uint256 public initialSharesRemaining;
    uint256 public feeIndex0;
    uint256 public feeIndex1;
    uint256 public bonusIndex0;
    uint256 public bonusIndex1;
    uint256 private growth0;
    uint256 private growth1;
    bool public feesFrozen;
    bool private frozenFeesCollected;
    uint256 private collect0;
    uint256 private collect1;
    bytes32 private feeClaimHash;
    event TradingFeesClaimed(address indexed backer, address indexed asset, uint256 amount);

    /// @dev The hook calls before swaps to freeze growth before the first post-lock swap.
    /// Routine checkpoints occur on position/share changes; reading growth needs no transfer or mark.
    function checkpointFees() external {
        if (msg.sender != address(hook)) revert NotHookOrEngine();
        if (block.timestamp >= unlocksAt) _checkpointFees();
    }

    function _checkpointFees() private {
        if (phase != Phase.Opened || feesFrozen) return;
        (uint256 g0, uint256 g1) = poolManager.getFeeGrowthInside(
            key.toId(), TickMath.minUsableTick(TICK_SPACING), TickMath.maxUsableTick(TICK_SPACING)
        );
        (uint128 liquidity,,) = _position();
        uint256 delta0;
        uint256 delta1;
        // V4 growth is a wrapping uint256 accumulator.
        unchecked { delta0 = g0 - growth0; delta1 = g1 - growth1; }
        uint256 supply = engineContract.totalSupply();
        if (supply != 0) {
            uint256 fees0 = Math.mulDiv(delta0, liquidity, Q128);
            uint256 fees1 = Math.mulDiv(delta1, liquidity, Q128);
            feeIndex0 += Math.mulDiv(fees0, Q128, supply);
            feeIndex1 += Math.mulDiv(fees1, Q128, supply);
            uint256 eligible = initialSharesRemaining;
            if (eligible != 0) {
                bonusIndex0 += Math.mulDiv(Math.mulDiv(fees0, teamShares, supply), Q128, eligible);
                bonusIndex1 += Math.mulDiv(Math.mulDiv(fees1, teamShares, supply), Q128, eligible);
            }
        }
        growth0 = g0;
        growth1 = g1;
        if (block.timestamp >= unlocksAt) feesFrozen = true;
    }

    function _position() private view returns (uint128, uint256, uint256) {
        return poolManager.getPositionInfo(key.toId(), address(engineContract),
            TickMath.minUsableTick(TICK_SPACING), TickMath.maxUsableTick(TICK_SPACING), bytes32(0));
    }

    function beforeLiquidityChange() external {
        if (msg.sender != address(hook)) revert NotHookOrEngine();
        _checkpointFees();
        if (feesFrozen && !frozenFeesCollected) {
            (uint128 liquidity, uint256 last0, uint256 last1) = _position();
            uint256 d0;
            uint256 d1;
            unchecked { d0 = growth0 - last0; d1 = growth1 - last1; }
            collect0 = Math.mulDiv(d0, liquidity, Q128);
            collect1 = Math.mulDiv(d1, liquidity, Q128);
        }
    }

    /// @dev Hook mints PoolManager claims for these amounts instead of transferring either token.
    function routeTradingFees(uint256 amount0, uint256 amount1) external returns (uint256 cut0, uint256 cut1) {
        if (msg.sender != address(hook)) revert NotHookOrEngine();
        if (!feesFrozen) return (amount0, amount1);
        if (!frozenFeesCollected) {
            frozenFeesCollected = true;
            return (Math.min(collect0, amount0), Math.min(collect1, amount1));
        }
    }

    /// @dev Engine calls before updating balances; ordinary transfers settle earned fees to the sender.
    function beforeShareTransfer(address from, address to, uint256 value) external {
        if (msg.sender != address(engineContract)) revert NotHookOrEngine();
        _checkpointFees();
        _settleRewards(from);
        if (to != from) _settleRewards(to);
        // Initial units leave first, including burns. Neither transfers back nor later adds restore them.
        // Self/zero transfers preserve eligibility; unclaimed initial shares remain in this contract.
        if (from != to && from != address(this)) {
            uint256 retired = Math.min(value, initialPositions[from].shares);
            initialPositions[from].shares -= retired;
            initialSharesRemaining -= retired;
        }
    }

    function _settleRewards(address who) private {
        if (who == address(0) || who == address(this)) return;
        Reward storage r = rewards[who];
        uint256 shares = engineContract.balanceOf(who);
        _creditReward(r, shares, feeIndex0 - r.index0, feeIndex1 - r.index1);
        r.index0 = feeIndex0;
        r.index1 = feeIndex1;
        InitialPosition storage p = initialPositions[who];
        _creditReward(r, p.shares, bonusIndex0 - p.index0, bonusIndex1 - p.index1);
        p.index0 = bonusIndex0;
        p.index1 = bonusIndex1;
    }

    /// @dev Keep sub-unit account remainders so claim frequency and zero-share transfers cannot
    /// discard a holder's earned fractions. Pool/index dust is never assigned to a final claimant.
    function _creditReward(Reward storage r, uint256 shares, uint256 delta0, uint256 delta1) private {
        uint256 rem0 = r.remainder0 + mulmod(shares, delta0, Q128);
        uint256 rem1 = r.remainder1 + mulmod(shares, delta1, Q128);
        r.owed0 += Math.mulDiv(shares, delta0, Q128) + rem0 / Q128;
        r.owed1 += Math.mulDiv(shares, delta1, Q128) + rem1 / Q128;
        r.remainder0 = rem0 % Q128;
        r.remainder1 = rem1 % Q128;
    }

    /// @notice Claim one fee leg independently. Earned fees remain claimable after shares are withdrawn.
    function claimTradingFees(bool firstToken) external nonReentrant returns (uint256 amount) {
        if (phase != Phase.Opened) revert WrongPhase();
        // A failing collection must not block an already funded, independent fee leg.
        try engineContract.harvest() {} catch {}
        _settleRewards(msg.sender);
        Reward storage r = rewards[msg.sender];
        amount = firstToken ? r.owed0 : r.owed1;
        if (amount == 0) revert NothingToClaim();
        if (firstToken) r.owed0 = 0; else r.owed1 = 0;
        Currency currency = firstToken ? key.currency0 : key.currency1;
        bytes memory data = abi.encode(currency, msg.sender, amount);
        feeClaimHash = keccak256(data);
        poolManager.unlock(data);
        delete feeClaimHash;
        emit TradingFeesClaimed(msg.sender, Currency.unwrap(currency), amount);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || feeClaimHash == bytes32(0) || keccak256(data) != feeClaimHash) {
            revert NotHookOrEngine();
        }
        (Currency currency, address recipient, uint256 amount) = abi.decode(data, (Currency, address, uint256));
        poolManager.burn(address(this), currency.toId(), amount);
        poolManager.take(currency, recipient, amount);
        return bytes("");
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
