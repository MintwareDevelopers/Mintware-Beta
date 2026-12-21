// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title  MWTimelockedRiskParams
/// @notice Bounds risk-parameter changes, delaying live loosening by 48 hours while allowing immediate tightening.
abstract contract MWTimelockedRiskParams {
    /// @notice Delay between propose and confirm for a risk-INCREASING change. 48h to detect + cancel.
    uint256 public constant RISK_PARAM_DELAY = 48 hours;

    struct RiskParamChange {
        uint256 value;  // proposed primary value
        uint256 value2; // proposed secondary value (0 / unused for single-slot params)
        uint256 eta;    // earliest confirm timestamp; 0 == nothing pending
    }

    /// @notice Pending scheduled change per param id (bytes32 tag). `eta == 0` means none pending.
    mapping(bytes32 => RiskParamChange) public pendingRiskParam;

    event RiskParamProposed(bytes32 indexed param, uint256 oldVal, uint256 newVal, uint256 newVal2, uint256 eta);
    event RiskParamConfirmed(bytes32 indexed param, uint256 oldVal, uint256 newVal, uint256 newVal2);
    event RiskParamCancelled(bytes32 indexed param, uint256 newVal, uint256 newVal2);

    error NoRiskParamPending();
    error RiskParamDelayNotElapsed();

    // ── inheritor hooks (describe this contract's params) ─────────────────────────────

    /// @dev Bounds-check `v`/`v2` for `param`; REVERT if out of range. Runs at propose time AND re-runs at
    ///      confirm time (cheap belt-and-suspenders — a param's constant bounds cannot change, but this keeps
    ///      a confirm from ever writing a value the current code would reject).
    function _validateRiskParam(bytes32 param, uint256 v, uint256 v2) internal view virtual;

    /// @dev Write the storage variable(s) for `param` and emit the contract's own domain event. Called on an
    ///      instant change and on a confirmed one.
    function _writeRiskParam(bytes32 param, uint256 v, uint256 v2) internal virtual;

    /// @dev Current primary value of `param` (for the disclosure events' `oldVal`).
    function _readRiskParam(bytes32 param) internal view virtual returns (uint256);

    /// @dev True iff applying (`v`,`v2`) to `param` may happen INSTANTLY — i.e. the surface is not yet live
    ///      (`!_riskParamsLive()`) OR the change is risk-decreasing / neutral (a safety tightening). The
    ///      inheritor reads its own current state to decide direction. A `false` return routes the change
    ///      through the 48h timelock.
    function _riskParamInstant(bytes32 param, uint256 v, uint256 v2) internal view virtual returns (bool);

    // ── the shared change process (wrapped by onlyOwner setters in the inheritor) ──────

    /// @dev PROPOSE (or instantly apply). Bounds first, then: instant → write now; else schedule at +48h,
    ///      OVERWRITING any prior pending change for this param (a re-propose replaces the queue entry).
    function _changeRiskParam(bytes32 param, uint256 v, uint256 v2) internal {
        _validateRiskParam(param, v, v2);
        uint256 oldVal = _readRiskParam(param);
        if (_riskParamInstant(param, v, v2)) {
            _writeRiskParam(param, v, v2);
            // AUDIT (L1): a safety-instant change SUPERSEDES any queued (now-stale) change for this param
            // — drop it so a pre-existing loosening can't later be confirmed to silently revert this
            // tightening. "Safety never waits" must also mean safety is durable.
            RiskParamChange memory stale = pendingRiskParam[param];
            if (stale.eta != 0) {
                delete pendingRiskParam[param];
                emit RiskParamCancelled(param, stale.value, stale.value2);
            }
            emit RiskParamConfirmed(param, oldVal, v, v2);
            return;
        }
        uint256 eta = block.timestamp + RISK_PARAM_DELAY;
        pendingRiskParam[param] = RiskParamChange({value: v, value2: v2, eta: eta});
        emit RiskParamProposed(param, oldVal, v, v2, eta);
    }

    /// @dev CONFIRM a timelocked change once its 48h has elapsed. Re-validates bounds, then writes.
    function _confirmRiskParam(bytes32 param) internal {
        RiskParamChange memory c = pendingRiskParam[param];
        if (c.eta == 0) revert NoRiskParamPending();
        if (block.timestamp < c.eta) revert RiskParamDelayNotElapsed();
        _validateRiskParam(param, c.value, c.value2);
        uint256 oldVal = _readRiskParam(param);
        delete pendingRiskParam[param];
        _writeRiskParam(param, c.value, c.value2);
        emit RiskParamConfirmed(param, oldVal, c.value, c.value2);
    }

    /// @dev CANCEL a pending change (abort a rogue / superseded proposal before it can be confirmed).
    function _cancelRiskParam(bytes32 param) internal {
        RiskParamChange memory c = pendingRiskParam[param];
        if (c.eta == 0) revert NoRiskParamPending();
        delete pendingRiskParam[param];
        emit RiskParamCancelled(param, c.value, c.value2);
    }

    /// @dev Surface-live predicate. Overridden by the inheritor (`activated` / `settlementRail set` / oracle
    ///      initialized). Default: always live (fail-safe — an inheritor that forgets to override still gets
    ///      the timelock). Exposed as a hook so `_riskParamInstant` implementations can share it.
    function _riskParamsLive() internal view virtual returns (bool) {
        return true;
    }
}
