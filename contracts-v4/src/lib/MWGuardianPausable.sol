// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {MWPauseDuration} from "./MWPauseDuration.sol";

interface IPauseDurationModule {
    function configurePauseDuration(uint256 storageSlot, uint256 seconds_, uint8 op) external;
}

/// @title  MWGuardianPausable
/// @notice Shared engine emergency controls: guardian/owner pause, owner resume, timed public resume.
/// @dev Consumers gate new risk with `whenNotPaused`, never withdrawals, harvest or fee claims.
/// Ownership requires acceptance and cannot be renounced. Weakening auto-heal waits 48 hours.
abstract contract MWGuardianPausable is Ownable2Step, Pausable {
    /// @notice Address permitted to fast-pause (monitoring bot / guardian multisig).
    address public guardian;

    /// @notice AUDIT M5: timestamp of the current pause (0 when unpaused). Used by the auto-heal below.
    uint256 public pausedAt;

    /// @notice Anyone may resume after this timeout; default 30 days. Zero disables auto-heal.
    /// Pausing never blocks exits. The timeout bounds interruptions of new risk, not withdrawals.
    MWPauseDuration.State private _pauseDuration;

    function maxPauseDuration() public view returns (uint256) { return _pauseDuration.current; }
    function pendingMaxPauseDuration() external view returns (uint256 seconds_, uint256 eta) {
        return (_pauseDuration.pending, _pauseDuration.eta);
    }

    event GuardianSet(address indexed guardian);
    event MaxPauseDurationSet(uint256 seconds_);
    event MaxPauseDurationProposed(uint256 seconds_, uint256 eta);
    event MaxPauseDurationCancelled();
    event AutoUnpaused(uint256 pausedAt, uint256 at);

    error NotGuardianOrOwner();
    error PauseTimeoutNotReached();
    error AutoHealDisabled();
    error RenounceDisabled();

    constructor(address initialOwner) Ownable(initialOwner) { _pauseDuration.current = 30 days; }

    function renounceOwnership() public pure override { revert RenounceDisabled(); }

    /// @dev Guardian or owner may pause; only owner may manually unpause before the timeout.
    modifier onlyGuardianOrOwner() {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardianOrOwner();
        _;
    }

    /// @notice Set the guardian permitted to fast-pause. Owner only.
    function setGuardian(address _guardian) external onlyOwner {
        guardian = _guardian;
        emit GuardianSet(_guardian);
    }

    /// @notice Tightening is instant; disabling auto-heal (0) or lengthening it proposes a 48h delay.
    /// Any new setting supersedes the previous proposal. Enabling a finite timeout from 0 is instant.
    function setMaxPauseDuration(uint256 seconds_) external onlyOwner {
        _configureMaxPauseDuration(seconds_, 0);
    }

    function applyMaxPauseDuration() external onlyOwner {
        _configureMaxPauseDuration(0, 1);
    }

    function cancelMaxPauseDuration() external onlyOwner {
        _configureMaxPauseDuration(0, 2);
    }

    /// @dev Only the codehash-pinned lifecycle module is supplied by the engine implementation.
    function _pauseDurationModule() internal view virtual returns (address);

    function _configureMaxPauseDuration(uint256 seconds_, uint8 op) private {
        MWPauseDuration.State storage s = _pauseDuration;
        uint256 storageSlot;
        assembly ("memory-safe") { storageSlot := s.slot }
        (bool success, bytes memory output) = _pauseDurationModule().delegatecall(
            abi.encodeCall(IPauseDurationModule.configurePauseDuration, (storageSlot, seconds_, op))
        );
        if (!success) assembly ("memory-safe") { revert(add(output, 0x20), mload(output)) }
    }

    /// @notice Emergency pause — callable by the guardian (fast) or the owner. Stamps `pausedAt` so the
    ///         auto-heal timeout can bound how long a fast-pause may stand.
    function pause() external onlyGuardianOrOwner {
        pausedAt = block.timestamp;
        _pause();
    }

    /// @notice Resume operations — owner only (deliberate).
    function unpause() external onlyOwner {
        pausedAt = 0;
        _unpause();
    }

    /// @notice Permissionless resume after the effective timeout. Disabled when the timeout is zero.
    function unpauseAfterTimeout() external {
        if (maxPauseDuration() == 0) revert AutoHealDisabled();
        _requirePaused();
        if (block.timestamp < pausedAt + maxPauseDuration()) revert PauseTimeoutNotReached();
        emit AutoUnpaused(pausedAt, block.timestamp);
        pausedAt = 0;
        _unpause();
    }
}
