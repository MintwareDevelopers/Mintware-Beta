// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Pause-timeout state transitions used by the lifecycle module.
/// @dev The shared guardian base enforces ownership and supplies its own storage slot under delegatecall.
library MWPauseDuration {
    struct State { uint256 current; uint256 pending; uint256 eta; }
    event MaxPauseDurationSet(uint256 seconds_);
    event MaxPauseDurationProposed(uint256 seconds_, uint256 eta);
    event MaxPauseDurationCancelled();
    error PauseDurationNotReady();

    /// @param op 0 = set/propose, 1 = apply, 2 = cancel. Only the shared base supplies this value.
    function configure(uint256 storageSlot, uint256 seconds_, uint8 op) internal {
        State storage s;
        assembly ("memory-safe") { s.slot := storageSlot }
        if (op == 0) {
            if (seconds_ != s.current && (seconds_ == 0 || (s.current != 0 && seconds_ > s.current))) {
                s.pending = seconds_;
                s.eta = block.timestamp + 48 hours;
                emit MaxPauseDurationProposed(seconds_, s.eta);
                return;
            }
            s.current = seconds_;
            if (s.eta != 0) emit MaxPauseDurationCancelled();
        } else if (op == 1) {
            if (s.eta == 0 || block.timestamp < s.eta) revert PauseDurationNotReady();
            s.current = s.pending;
        } else {
            emit MaxPauseDurationCancelled();
        }
        delete s.pending;
        delete s.eta;
        if (op != 2) emit MaxPauseDurationSet(s.current);
    }
}
