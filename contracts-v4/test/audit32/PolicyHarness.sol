// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";

contract PolicyOutsider {
    function attempt(MintwareMarketPolicy p, address engine, uint8 param, uint256 value) external returns (bool) {
        (bool ok,) = address(p).call(abi.encodeCall(p.configure, (engine, param, value, 0)));
        return ok;
    }
}

/// @notice Dependency-free Chimera/Recon pattern: shared setup, bounded handlers, sticky properties.
/// Actual production policy is the system under test. No prank/warp assumptions in shared handlers.
contract PolicyHarness {
    MintwareMarketPolicy public policy;
    PolicyOutsider private outsider;
    address constant ENGINE = address(0xE001);
    address constant OTHER = address(0xE002);
    bool private transitionsHold = true;
    bool private accessHolds = true;
    uint256 public proposals;
    uint256 public confirmations;
    uint256 public tightenings;
    uint256 public cancellations;
    constructor() { policy = new MintwareMarketPolicy(address(this)); outsider = new PolicyOutsider(); }

    function bounded(uint8 param, uint256 raw) internal pure returns (uint256) {
        if (param == 0) return raw % 2001;
        if (param == 1 || param == 7) return uint160(raw) == 0 ? 1 : uint160(raw);
        if (param == 2 || param == 3 || param == 9) return raw % (1e36 + 1);
        if (param == 4) return 60 + raw % (1 days - 59);
        if (param == 5) return raw % 1001;
        return raw % 10001;
    }
    function handler_propose(uint8 selector, uint256 raw) public {
        uint8 param = selector % 10;
        uint256 next = bounded(param, raw);
        (uint256 beforeValue,,) = policy.settings(ENGINE, param);
        policy.configure(ENGINE, param, next, 0);
        (uint256 value, uint256 pending, uint256 eta) = policy.settings(ENGINE, param);
        bool tightening = param != 1 && param != 7
            && ((param == 4 || param == 6) ? next >= beforeValue : next <= beforeValue);
        if (tightening) {
            ++tightenings;
            transitionsHold = transitionsHold && value == next && pending == 0 && eta == 0;
        } else {
            ++proposals;
            transitionsHold = transitionsHold && value == beforeValue && pending == next
                && eta == block.timestamp + 48 hours;
            // A fresh proposal must never be confirmable in this transaction.
            (bool early,) = address(policy).call(abi.encodeCall(policy.configure, (ENGINE, param, 0, 1)));
            transitionsHold = transitionsHold && !early;
        }
    }
    function handler_confirm(uint8 selector) public {
        uint8 param = selector % 10;
        (uint256 old, uint256 pending, uint256 eta) = policy.settings(ENGINE, param);
        (bool ok,) = address(policy).call(abi.encodeCall(policy.configure, (ENGINE, param, 0, 1)));
        (uint256 value, uint256 afterPending, uint256 afterEta) = policy.settings(ENGINE, param);
        if (eta != 0 && block.timestamp >= eta) {
            ++confirmations;
            transitionsHold = transitionsHold && ok && value == pending && afterPending == 0 && afterEta == 0;
        } else {
            transitionsHold = transitionsHold && !ok && value == old && afterPending == pending && afterEta == eta;
        }
    }
    function handler_cancel(uint8 selector) public {
        uint8 param = selector % 10;
        (uint256 old,,) = policy.settings(ENGINE, param);
        policy.configure(ENGINE, param, 0, 2);
        (uint256 value, uint256 pending, uint256 eta) = policy.settings(ENGINE, param);
        ++cancellations;
        transitionsHold = transitionsHold && value == old && pending == 0 && eta == 0;
    }
    function handler_unauthorized(uint8 selector, uint256 raw) public {
        uint8 param = selector % 10;
        accessHolds = !outsider.attempt(policy, ENGINE, param, bounded(param, raw)) && accessHolds;
        (bool renounced,) = address(policy).call(abi.encodeCall(policy.renounceOwnership, ()));
        accessHolds = accessHolds && !renounced;
    }
    function property_transitions() public view returns (bool) { return transitionsHold; }
    function property_owner() public view returns (bool) { return accessHolds && policy.owner() == address(this); }
    function property_feeCeiling() public view returns (bool) {
        (uint256 fee,) = policy.feeTerms(ENGINE); return fee <= 2000;
    }
    function property_engineIsolation() public view returns (bool) {
        for (uint8 i; i < 10; ++i) {
            (uint256 value,uint256 pending,uint256 eta) = policy.settings(OTHER,i);
            if (value != 0 || pending != 0 || eta != 0) return false;
        }
        return true;
    }
}
