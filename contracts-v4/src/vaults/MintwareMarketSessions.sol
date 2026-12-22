// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @notice Governance-maintained US-equity reference sessions, not a trading or withdrawal gate.
/// @dev Windows are half-open UTC seconds from Monday 00:00 in the standard-time week.
/// A DST shift of +3600 moves those windows one hour earlier in UTC. Closures are absolute UTC.
contract MintwareMarketSessions is Ownable2Step {
    enum Session {
        Regular,
        Extended,
        Overnight,
        Closed
    }

    struct Window {
        uint32 start;
        uint32 end;
        Session kind;
    }

    struct Transition {
        uint64 at;
        uint32 shift;
    }

    struct Closure {
        uint64 start;
        uint64 end;
    }

    uint256 public constant DELAY = 48 hours;
    uint256 public constant PROPOSAL_LIFETIME = 7 days;
    uint256 public constant MAX_WINDOWS = 32;
    uint256 public constant MAX_TRANSITIONS = 32;
    uint256 public constant MAX_CLOSURES = 64;
    uint256 public constant MAX_ELAPSED = 7 days;
    uint256 private constant WEEK = 7 days;
    uint256 private constant SEARCH_HORIZON = 370 days;
    Window[] public windows;
    Transition[] public transitions;
    Closure[] public closures;
    // Movement-only intervals: never used by sessionAt or freshness/navigation queries.
    Closure[] public emergencyClosures;
    bytes32 public pendingSchedule;
    uint64 public scheduleReadyAt;
    mapping(bytes32 => uint64) public removalReadyAt;

    error InvalidSchedule();
    error InvalidClosure();
    error DelayNotElapsed();
    error SearchLimit();
    error ProposalExpired();
    error RenounceDisabled();
    event ScheduleProposed(bytes32 indexed proposal, uint64 readyAt);
    event ScheduleApplied(bytes32 indexed proposal);
    event ScheduleCancelled();
    event ClosureAdded(uint64 start, uint64 end);
    event EmergencyClosureAdded(uint64 start, uint64 end);
    event EmergencyClosureRemovalProposed(uint64 start, uint64 end, uint64 readyAt);
    event EmergencyClosureRemoved(uint64 start, uint64 end);
    event EmergencyClosureRemovalCancelled(uint64 start, uint64 end);
    event ClosureRemovalProposed(uint64 start, uint64 end, uint64 readyAt);
    event ClosureRemoved(uint64 start, uint64 end);
    event ClosureRemovalCancelled(uint64 start, uint64 end);

    constructor(address owner_, Window[] memory windows_, Transition[] memory transitions_)
        Ownable(owner_)
    {
        _validate(windows_, transitions_);
        _replace(windows_, transitions_);
    }

    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function proposeSchedule(Window[] calldata w, Transition[] calldata t) external onlyOwner {
        _validate(w, t);
        pendingSchedule = keccak256(abi.encode(w, t));
        scheduleReadyAt = uint64(block.timestamp + DELAY);
        emit ScheduleProposed(pendingSchedule, scheduleReadyAt);
    }

    function applySchedule(Window[] calldata w, Transition[] calldata t) external onlyOwner {
        bytes32 proposal = keccak256(abi.encode(w, t));
        if (
            scheduleReadyAt == 0 || block.timestamp < scheduleReadyAt || proposal != pendingSchedule
        ) {
            revert DelayNotElapsed();
        }
        if (block.timestamp > scheduleReadyAt + PROPOSAL_LIFETIME) revert ProposalExpired();
        _replace(w, t);
        delete pendingSchedule;
        delete scheduleReadyAt;
        emit ScheduleApplied(proposal);
    }

    function cancelSchedule() external onlyOwner {
        delete pendingSchedule;
        delete scheduleReadyAt;
        emit ScheduleCancelled();
    }

    /// @notice Publish a holiday/early close at least 48 hours before it starts.
    /// @dev Reject near-term/backdated closures: Closed can loosen mark freshness. Adjacent intervals are allowed.
    function addClosure(uint64 start, uint64 end) external onlyOwner {
        if (start < block.timestamp + DELAY) revert InvalidClosure();
        _insertClosure(closures, start, end);
        emit ClosureAdded(start, end);
    }

    /// @notice Immediately stop session-time allowance accrual, without extending feed freshness.
    function addEmergencyClosure(uint64 start, uint64 end) external onlyOwner {
        if (start < block.timestamp) revert InvalidClosure();
        _insertClosure(emergencyClosures, start, end);
        emit EmergencyClosureAdded(start, end);
    }

    function _insertClosure(Closure[] storage list, uint64 start, uint64 end) private {
        uint256 n = list.length;
        if (start >= end || n == MAX_CLOSURES) revert InvalidClosure();
        uint256 i;
        while (i < n && list[i].start < start) ++i;
        if ((i > 0 && list[i - 1].end > start) || (i < n && end > list[i].start)) {
            revert InvalidClosure();
        }
        list.push();
        for (uint256 j = n; j > i; --j) {
            list[j] = list[j - 1];
        }
        list[i] = Closure(start, end);
    }

    function proposeRemoveEmergencyClosure(uint256 index) external onlyOwner {
        Closure memory c = emergencyClosures[index];
        uint64 ready = uint64(block.timestamp + DELAY);
        removalReadyAt[keccak256(abi.encode(true, c))] = ready;
        emit EmergencyClosureRemovalProposed(c.start, c.end, ready);
    }

    function cancelRemoveEmergencyClosure(uint256 index) external onlyOwner {
        Closure memory c = emergencyClosures[index];
        delete removalReadyAt[keccak256(abi.encode(true, c))];
        emit EmergencyClosureRemovalCancelled(c.start, c.end);
    }

    function removeEmergencyClosure(uint256 index) external onlyOwner {
        Closure memory c = emergencyClosures[index];
        bytes32 id = keccak256(abi.encode(true, c));
        uint64 ready = removalReadyAt[id];
        if (ready == 0 || block.timestamp < ready) revert DelayNotElapsed();
        if (block.timestamp > ready + PROPOSAL_LIFETIME) revert ProposalExpired();
        delete removalReadyAt[id];
        for (uint256 i = index; i + 1 < emergencyClosures.length; ++i) {
            emergencyClosures[i] = emergencyClosures[i + 1];
        }
        emergencyClosures.pop();
        emit EmergencyClosureRemoved(c.start, c.end);
    }

    function proposeRemoveClosure(uint256 index) external onlyOwner {
        Closure memory c = closures[index];
        uint64 ready = uint64(block.timestamp + DELAY);
        removalReadyAt[keccak256(abi.encode(c))] = ready;
        emit ClosureRemovalProposed(c.start, c.end, ready);
    }

    function cancelRemoveClosure(uint256 index) external onlyOwner {
        Closure memory c = closures[index];
        delete removalReadyAt[keccak256(abi.encode(c))];
        emit ClosureRemovalCancelled(c.start, c.end);
    }

    function removeClosure(uint256 index) external onlyOwner {
        Closure memory c = closures[index];
        bytes32 id = keccak256(abi.encode(c));
        uint64 ready = removalReadyAt[id];
        if (ready == 0 || block.timestamp < ready) revert DelayNotElapsed();
        if (block.timestamp > ready + PROPOSAL_LIFETIME) revert ProposalExpired();
        delete removalReadyAt[id];
        for (uint256 i = index; i + 1 < closures.length; ++i) {
            closures[i] = closures[i + 1];
        }
        closures.pop();
        emit ClosureRemoved(c.start, c.end);
    }

    function sessionAt(uint256 timestamp) public view returns (Session kind) {
        if (timestamp > type(uint64).max) revert SearchLimit();
        uint256 index = _closureIndex(timestamp);
        if (index > 0 && timestamp < closures[index - 1].end) return Session.Closed;
        index = _transitionIndex(timestamp);
        uint256 shift = index > 0 ? transitions[index - 1].shift : 0;
        uint256 phase = (timestamp + 3 days + shift) % WEEK;
        uint256 lo;
        uint256 hi = windows.length;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (windows[mid].start <= phase) lo = mid + 1;
            else hi = mid;
        }
        if (lo > 0 && phase < windows[lo - 1].end) return windows[lo - 1].kind;
        return Session.Closed;
    }

    /// @notice First non-Closed instant at/after timestamp; zero if none within 370 days.
    function nextOpen(uint256 timestamp) external view returns (uint256) {
        uint256 cursor = timestamp;
        for (uint256 i; i < 2 * (MAX_CLOSURES + MAX_TRANSITIONS) + 4; ++i) {
            (Session kind,, uint256 end) = _segment(cursor);
            if (kind != Session.Closed) return cursor;
            if (end - timestamp > SEARCH_HORIZON) return 0;
            cursor = end;
        }
        revert SearchLimit();
    }

    /// @notice Latest Closed -> open boundary in (timestamp - lookback, timestamp], or zero.
    /// @dev Open labels are contiguous; emergencies do not change sessions. No observation tx needed.
    function latestOpen(uint256 timestamp, uint256 lookback) external view returns (uint256) {
        if (lookback > MAX_ELAPSED) revert SearchLimit();
        uint256 floor = timestamp > lookback ? timestamp - lookback : 0;
        uint256 cursor = timestamp;
        for (uint256 i; i < 256; ++i) {
            (Session kind, uint256 start,) = _segment(cursor);
            if (kind == Session.Closed) return cursor == timestamp ? 0 : cursor + 1;
            if (start <= floor) return 0;
            cursor = start - 1;
        }
        revert SearchLimit();
    }

    /// @notice Zero while open; otherwise seconds since the most recent open interval ended.
    /// @dev Returns uint256.max if no prior opening is found within 370 days (or since epoch).
    function timeSinceClose(uint256 timestamp) external view returns (uint256) {
        uint256 cursor = timestamp;
        for (uint256 i; i < 2 * (MAX_CLOSURES + MAX_TRANSITIONS) + 4; ++i) {
            (Session kind, uint256 start,) = _segment(cursor);
            if (kind != Session.Closed) return cursor == timestamp ? 0 : timestamp - (cursor + 1);
            if (start == 0 || timestamp - start > SEARCH_HORIZON) return type(uint256).max;
            cursor = start - 1;
        }
        revert SearchLimit();
    }

    /// @notice Counts Regular, Extended and Overnight seconds in [from, to); at most seven days.
    function sessionSecondsBetween(uint256 from, uint256 to)
        external
        view
        returns (uint256 elapsed)
    {
        if (to < from || to - from > MAX_ELAPSED) revert SearchLimit();
        // Explicit work cap, including pathological tables that repeatedly shift across dense windows.
        for (uint256 i; from < to && i < 256 + 2 * MAX_CLOSURES; ++i) {
            (Session kind,, uint256 end) = _segment(from);
            uint256 index = _emergencyIndex(from);
            bool emergency = index > 0 && from < emergencyClosures[index - 1].end;
            if (emergency) {
                // Skip the entire emergency, including ordinary/DST boundaries inside it.
                end = emergencyClosures[index - 1].end;
            } else if (index < emergencyClosures.length && emergencyClosures[index].start < end) {
                end = emergencyClosures[index].start;
            }
            if (end > to) end = to;
            if (!emergency && kind != Session.Closed) elapsed += end - from;
            from = end;
        }
        if (from != to) revert SearchLimit();
    }

    function _segment(uint256 timestamp)
        private
        view
        returns (Session kind, uint256 start, uint256 end)
    {
        if (timestamp > type(uint64).max) revert SearchLimit();
        // Closures override schedule/DST boundaries inside them, avoiding scans through long holidays.
        uint256 lo = _closureIndex(timestamp);
        if (lo > 0 && timestamp < closures[lo - 1].end) {
            Closure memory c = closures[lo - 1];
            return (Session.Closed, c.start, c.end);
        }
        start = lo > 0 ? closures[lo - 1].end : 0;
        end = lo < closures.length ? closures[lo].start : type(uint256).max;
        lo = _transitionIndex(timestamp);
        uint256 shift;
        if (lo > 0) {
            Transition memory t = transitions[lo - 1];
            shift = t.shift;
            if (t.at > start) start = t.at;
        }
        if (lo < transitions.length && transitions[lo].at < end) end = transitions[lo].at;
        uint256 phase = (timestamp + 3 days + shift) % WEEK; // Unix epoch was Thursday.
        kind = Session.Closed;
        for (uint256 i; i < windows.length; ++i) {
            Window memory w = windows[i];
            if (phase >= w.start && phase < w.end) kind = w.kind;
            (start, end) = _boundary(timestamp, phase, w.start, start, end);
            (start, end) = _boundary(timestamp, phase, w.end % WEEK, start, end);
        }
    }

    function _emergencyIndex(uint256 timestamp) private view returns (uint256 lo) {
        uint256 hi = emergencyClosures.length;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (emergencyClosures[mid].start <= timestamp) lo = mid + 1;
            else hi = mid;
        }
    }

    function _closureIndex(uint256 timestamp) private view returns (uint256 lo) {
        uint256 hi = closures.length;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (closures[mid].start <= timestamp) lo = mid + 1;
            else hi = mid;
        }
    }

    function _transitionIndex(uint256 timestamp) private view returns (uint256 lo) {
        uint256 hi = transitions.length;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (transitions[mid].at <= timestamp) lo = mid + 1;
            else hi = mid;
        }
    }

    function _boundary(uint256 t, uint256 phase, uint256 b, uint256 start, uint256 end)
        private
        pure
        returns (uint256, uint256)
    {
        uint256 back = (phase + WEEK - b) % WEEK;
        if (back <= t && t - back > start) start = t - back;
        uint256 next = t + WEEK - back;
        if (next < end) end = next;
        return (start, end);
    }

    function _validate(Window[] memory w, Transition[] memory t) private pure {
        if (w.length == 0 || w.length > MAX_WINDOWS || t.length > MAX_TRANSITIONS) {
            revert InvalidSchedule();
        }
        for (uint256 i; i < w.length; ++i) {
            if (
                w[i].start >= w[i].end || w[i].end > WEEK || w[i].kind == Session.Closed
                    || (i > 0 && w[i - 1].end > w[i].start)
            ) revert InvalidSchedule();
        }
        for (uint256 i; i < t.length; ++i) {
            if ((t[i].shift != 0 && t[i].shift != 1 hours) || (i > 0 && t[i - 1].at >= t[i].at)) {
                revert InvalidSchedule();
            }
        }
    }

    function _replace(Window[] memory w, Transition[] memory t) private {
        delete windows;
        delete transitions;
        for (uint256 i; i < w.length; ++i) {
            windows.push(w[i]);
        }
        for (uint256 i; i < t.length; ++i) {
            transitions.push(t[i]);
        }
    }
}
