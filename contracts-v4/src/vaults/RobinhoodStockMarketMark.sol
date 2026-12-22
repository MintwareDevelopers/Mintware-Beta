// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { IMarketAssetMark } from "./IMarketAssetMark.sol";
import { IAggregatorV3MarketFeed } from "./ChainlinkUsdRatioMarketMark.sol";
import { MintwareMarketSessions } from "./MintwareMarketSessions.sol";

/// @notice Direct per-stock-token/USDG feed mark. The feed already includes the UI multiplier.
/// @dev Immutable validity/freshness bounds; deposits also require the engine pool-spot cross-check.
/// Calendar/corporate-action failures gate new risk only; complete engine exits do not need a mark.
contract RobinhoodStockMarketMark is IMarketAssetMark, Ownable2Step {
    struct Config {
        address stockFeed;
        address quoteFeed;
        address sequencerFeed;
        bool fixedQuote; // Explicit USDG = $1 assumption; requires quoteFeed == 0.
        bool feed24x7;
        uint32 maxAge;
        uint32 closedMaxAge;
        uint32 quoteMaxAge;
        uint32 corporateActionWindow; // Pre-effective window.
        uint32 corporateActionPostWindow;
        uint32 corporateActionSettleDelay;
        uint8 requiredProbes; // Bits: oraclePaused, paused, uiMultiplier, newUIMultiplier, effectiveAt.
        uint32 sequencerGracePeriod;
        uint128 minStockUsdWad;
        uint128 maxStockUsdWad;
        uint128 minQuoteUsdWad;
        uint128 maxQuoteUsdWad;
    }

    struct Observation {
        uint256 stock;
        uint256 quote;
        uint256 price;
        uint64 stockAt;
        uint64 quoteAt;
    }

    struct IssuerState {
        uint256 current;
        uint256 next;
        uint256 at;
        bool paused;
        bool multipliers;
    }

    uint256 public constant DELAY = 48 hours;
    uint256 public constant PROPOSAL_LIFETIME = 7 days;
    uint256 public constant PROBE_GAS = 100_000;
    uint8 public requiredProbes;
    uint8 public pendingProbeDrops;
    uint64 public probeDropReadyAt;
    uint64 public lastActionAcknowledgedAt;
    uint64 public acknowledgedActionAt;
    uint256 public lastMultiplier;
    uint256 public observedMultiplier;
    uint256 public observedChangeAt;

    address public immutable override asset;
    address public immutable override quoteAsset;
    MintwareMarketSessions public immutable calendar;
    uint8 public immutable stockFeedDecimals;
    uint8 public immutable quoteFeedDecimals;
    Config public config;

    error InvalidConfiguration();
    error InvalidFeed();
    error StaleFeed();
    error SequencerUnavailable();
    error CorporateActionPending();
    error RequiredProbeFailed(bytes4 selector);
    error DelayNotElapsed();
    error ProposalExpired();
    error RenounceDisabled();
    event ProbeDropProposed(uint8 mask, uint64 readyAt);
    event ProbeDropCancelled();
    event ProbesDropped(uint8 mask);
    event CorporateActionObserved(uint256 multiplier, uint256 at);
    event CorporateActionAcknowledged(uint256 multiplier, uint256 at);

    constructor(
        address owner_,
        address asset_,
        address quote_,
        MintwareMarketSessions calendar_,
        Config memory c
    ) Ownable(owner_) {
        if (
            asset_ == address(0) || quote_ == address(0) || asset_ == quote_
                || asset_.code.length == 0 || quote_.code.length == 0
                || address(calendar_).code.length == 0 || c.maxAge == 0 || c.closedMaxAge < c.maxAge
                || c.closedMaxAge > 7 days || c.corporateActionWindow > 7 days
                || c.corporateActionPostWindow > 7 days || c.corporateActionSettleDelay > 7 days
                || c.requiredProbes > 31 || c.minStockUsdWad == 0
                || c.maxStockUsdWad < c.minStockUsdWad || c.minQuoteUsdWad == 0
                || c.maxQuoteUsdWad < c.minQuoteUsdWad
                || (c.fixedQuote
                        ? c.quoteFeed != address(0) || c.minQuoteUsdWad > 1e18
                        || c.maxQuoteUsdWad < 1e18
                        : c.quoteFeed == address(0) || c.quoteMaxAge == 0)
                || (c.sequencerFeed == address(0)
                        ? c.sequencerGracePeriod != 0
                        : c.sequencerFeed.code.length == 0 || c.sequencerGracePeriod == 0)
        ) revert InvalidConfiguration();
        asset = asset_;
        quoteAsset = quote_;
        calendar = calendar_;
        stockFeedDecimals = _decimals(c.stockFeed);
        quoteFeedDecimals = c.fixedQuote ? 18 : _decimals(c.quoteFeed);
        config = c;
        uint8 probes = c.requiredProbes;
        for (uint8 j; j < 5; ++j) {
            (bool ok,) = _optionalWord(_selector(j));
            if (ok) probes |= uint8(1 << j);
            else if (probes & uint8(1 << j) != 0) revert RequiredProbeFailed(_selector(j));
        }
        // A supported selector is sticky-required even if not explicitly required at admission.
        requiredProbes = probes;
        // Validate admission, then seed only the corporate-action baseline. No price is stored.
        _read(true);
        IssuerState memory i = _issuer();
        lastMultiplier = i.multipliers ? i.current : 0;
        lastActionAcknowledgedAt = uint64(block.timestamp);
    }

    function session() public view returns (MintwareMarketSessions.Session) {
        return calendar.sessionAt(block.timestamp);
    }

    /// @notice Same sequencer admission selector as ChainlinkUsdRatioMarketMark for existing hooks.
    function sequencerUptimeFeed() external view returns (address) {
        return config.sequencerFeed;
    }

    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    /// @notice Drop only named required bits after notice; supported selectors remain inspected.
    function proposeDropProbes(uint8 mask) external onlyOwner {
        if (mask == 0 || mask & requiredProbes != mask) revert InvalidConfiguration();
        pendingProbeDrops = mask;
        probeDropReadyAt = uint64(block.timestamp + DELAY);
        emit ProbeDropProposed(mask, probeDropReadyAt);
    }

    function cancelDropProbes() external onlyOwner {
        delete pendingProbeDrops;
        delete probeDropReadyAt;
        emit ProbeDropCancelled();
    }

    function applyDropProbes() external onlyOwner {
        _ready(probeDropReadyAt);
        uint8 mask = pendingProbeDrops;
        requiredProbes &= ~mask;
        delete pendingProbeDrops;
        delete probeDropReadyAt;
        emit ProbesDropped(mask);
    }

    function _ready(uint64 ready) private view {
        if (ready == 0 || block.timestamp < ready) revert DelayNotElapsed();
        if (block.timestamp > ready + PROPOSAL_LIFETIME) revert ProposalExpired();
    }

    /// @notice Deposit status: pending until the changed multiplier is acknowledged.
    /// @dev Swap consumers must use swapPauseUntil(), not this potentially indefinite status.
    function corporateActionPending() public view returns (bool) {
        IssuerState memory i = _issuer();
        if (_pending(i, type(uint256).max, false)) return true;
        (,,, uint256 stockAt,) = IAggregatorV3MarketFeed(config.stockFeed).latestRoundData();
        return _pending(i, stockAt, false);
    }

    /// @notice Bounded swap veto, independent of feeds and acknowledgment availability.
    /// @dev Zero before the pre-window or without a dated/observed action. The deadline is exclusive.
    /// Unannounced changes need observeCorporateAction(); until then the unavailable mark fails open.
    function swapPauseUntil() external view returns (uint256) {
        IssuerState memory i = _issuer();
        if (!i.multipliers) return 0;
        uint256 at = observedChangeAt;
        if (at == 0) {
            bool changed = lastMultiplier != 0 && i.current != lastMultiplier;
            if (changed && _unannounced(i)) return 0;
            at = i.at == 0 ? acknowledgedActionAt : i.at;
        }
        if (at == 0 || (at > block.timestamp && at - block.timestamp > config.corporateActionWindow)) {
            return 0;
        }
        return at + uint256(config.corporateActionPostWindow) + config.corporateActionSettleDelay;
    }

    /// @notice Issuer flags are timed separately by the hook; they still gate deposits indefinitely.
    function issuerPaused() external view returns (bool) {
        return _issuer().paused;
    }

    /// @notice Anyone may acknowledge a multiplier change once the live feed has settled.
    /// @dev Ordinary feed updates need no transaction and cannot change this action baseline.
    function acknowledgeCorporateAction() external {
        _read(true);
        IssuerState memory i = _issuer();
        if (!i.multipliers || (i.current == lastMultiplier && observedMultiplier == 0)) return;
        acknowledgedActionAt = uint64(
            observedMultiplier == 0
                ? i.at
                : i.at <= block.timestamp ? Math.max(i.at, observedChangeAt) : observedChangeAt
        );
        lastMultiplier = i.current;
        lastActionAcknowledgedAt = uint64(block.timestamp);
        delete observedMultiplier;
        delete observedChangeAt;
        emit CorporateActionAcknowledged(i.current, block.timestamp);
    }

    /// @notice Start a conservative observation-time window for an unannounced multiplier change.
    /// @dev Needed only when effectiveAt is absent/old/future relative to a changed current multiplier.
    /// Repeated calls for the same multiplier cannot restart the timer.
    function observeCorporateAction() external {
        IssuerState memory i = _issuer();
        if (
            i.multipliers && lastMultiplier != 0
                && ((i.current != lastMultiplier && _unannounced(i)) || observedMultiplier != 0)
                && observedMultiplier != i.current
        ) {
            observedMultiplier = i.current;
            observedChangeAt = block.timestamp;
            emit CorporateActionObserved(i.current, block.timestamp);
        }
    }

    /// @inheritdoc IMarketAssetMark
    function latestMark() external view returns (uint256 priceWad, uint64 updatedAt) {
        Observation memory current = _read(false);
        return (current.price, _oldest(current));
    }

    function _read(bool acknowledging) private view returns (Observation memory o) {
        Config memory c = config;
        if (c.sequencerFeed != address(0)) {
            (uint80 round, int256 answer, uint256 started,,) =
                IAggregatorV3MarketFeed(c.sequencerFeed).latestRoundData();
            if (
                round == 0 || answer != 0 || started == 0 || started > block.timestamp
                    || block.timestamp - started <= c.sequencerGracePeriod
            ) revert SequencerUnavailable();
        }
        IssuerState memory issuer = _issuer();
        if (_pending(issuer, type(uint256).max, acknowledging)) {
            revert CorporateActionPending();
        }
        uint256 age = !c.feed24x7 && session() == MintwareMarketSessions.Session.Closed
            ? c.closedMaxAge
            : c.maxAge;
        (o.stock, o.stockAt) =
            _answer(c.stockFeed, stockFeedDecimals, c.minStockUsdWad, c.maxStockUsdWad, age);
        if (c.fixedQuote) {
            o.quote = 1e18;
            o.quoteAt = o.stockAt; // A fixed dollar has no separate observation to refresh the stock.
        } else {
            (o.quote, o.quoteAt) = _answer(
                c.quoteFeed, quoteFeedDecimals, c.minQuoteUsdWad, c.maxQuoteUsdWad, c.quoteMaxAge
            );
        }
        if (_pending(issuer, o.stockAt, acknowledging)) revert CorporateActionPending();
        o.price = Math.mulDiv(o.stock, 1e18, o.quote);
        if (o.price == 0) revert InvalidFeed();
    }

    function _unannounced(IssuerState memory i) private view returns (bool) {
        return i.at == 0 || i.at <= lastActionAcknowledgedAt || i.at > block.timestamp;
    }

    function _pending(IssuerState memory i, uint256 stockAt, bool acknowledging)
        private
        view
        returns (bool)
    {
        if (i.paused) return true;
        if (!i.multipliers) return false;
        // Direct reads still require a post-action feed if the issuer clears its effective time.
        if (
            acknowledgedActionAt != 0
                && stockAt <= acknowledgedActionAt + config.corporateActionSettleDelay
        ) return true;
        bool changed = lastMultiplier != 0 && i.current != lastMultiplier;
        uint256 at = i.at;
        if (observedMultiplier != 0) {
            // A detected action remains latched even if the multiplier returns to lastMultiplier.
            if (observedMultiplier != i.current) return true;
            at = i.at <= block.timestamp ? Math.max(i.at, observedChangeAt) : observedChangeAt;
        } else if (changed && _unannounced(i)) {
            return true;
        }
        if (at == 0) return i.current != i.next;
        if (at > block.timestamp) {
            return at - block.timestamp <= config.corporateActionWindow;
        }
        if (i.current != i.next || block.timestamp - at <= config.corporateActionPostWindow) {
            return true;
        }
        if (stockAt <= at + config.corporateActionSettleDelay) return true;
        return !acknowledging && (changed || observedMultiplier != 0);
    }

    function _selector(uint8 j) private pure returns (bytes4) {
        if (j == 0) return bytes4(keccak256("oraclePaused()"));
        if (j == 1) return bytes4(keccak256("paused()"));
        if (j == 2) return bytes4(keccak256("uiMultiplier()"));
        if (j == 3) return bytes4(keccak256("newUIMultiplier()"));
        return bytes4(keccak256("effectiveAt()"));
    }

    function _issuer() private view returns (IssuerState memory i) {
        uint8 supported;
        for (uint8 j; j < 5; ++j) {
            bytes4 selector = _selector(j);
            (bool ok, uint256 value) = _optionalWord(selector);
            if (!ok) {
                if (requiredProbes & uint8(1 << j) != 0) revert RequiredProbeFailed(selector);
                continue;
            }
            supported |= uint8(1 << j);
            if (j < 2) i.paused = i.paused || value != 0;
            else if (j == 2) i.current = value;
            else if (j == 3) i.next = value;
            else i.at = value;
        }
        i.multipliers = supported & 28 == 28;
        if (i.multipliers && (i.current == 0 || i.next == 0 || i.at > type(uint64).max)) {
            revert InvalidFeed();
        }
    }

    function _answer(address feed, uint8 decimals_, uint256 min, uint256 max, uint256 age)
        private
        view
        returns (uint256 answer, uint64 at)
    {
        (uint80 round, int256 raw,, uint256 time, uint80 answered) =
            IAggregatorV3MarketFeed(feed).latestRoundData();
        if (
            round == 0 || answered < round || raw <= 0 || time == 0 || time > block.timestamp
                || time > type(uint64).max
        ) revert InvalidFeed();
        answer = Math.mulDiv(uint256(raw), 1e18, 10 ** decimals_);
        if (answer < min || answer > max) revert InvalidFeed();
        if (block.timestamp - time > age) revert StaleFeed();
        at = uint64(time);
    }

    function _decimals(address feed) private view returns (uint8 d) {
        if (feed.code.length == 0) revert InvalidConfiguration();
        d = IAggregatorV3MarketFeed(feed).decimals();
        if (d > 18) revert InvalidConfiguration();
    }

    function _oldest(Observation memory o) private pure returns (uint64) {
        return o.stockAt < o.quoteAt ? o.stockAt : o.quoteAt;
    }

    function _optionalWord(bytes4 selector) private view returns (bool ok, uint256 value) {
        address token = asset;
        // Bound gas and returndata: absent/reverting/non-word optional selectors cannot break decoding.
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, selector)
            ok := staticcall(PROBE_GAS, token, ptr, 4, ptr, 32)
            ok := and(ok, eq(returndatasize(), 32))
            if ok { value := mload(ptr) }
        }
    }
}
