// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

interface IReserveMarket {
    function setReserveAddress(address reserve) external;
    function balanceOf(address account) external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function totalNav() external view returns (uint256);
}

/// @notice Shared per-chain governance. Production owner must be a Safe.
/// @dev Per-engine settings; unset engines have zero fees and disabled keeper caps.
contract MintwareMarketPolicy is Ownable2Step {
    uint256 public constant DELAY = 48 hours;
    uint256 public constant FEE_CEILING_BPS = 2000;
    // 0 fee bps, 1 recipient, 2 action cap, 3 rolling cap, 4 interval,
    // 5 slippage bps, 6 minimum idle bps, 7 reserve address, 8 reserve ratio, 9 reserve cap.
    struct Setting { uint256 value; uint256 pending; uint256 eta; }
    mapping(address => mapping(uint8 => Setting)) public settings;
    event PolicyChange(address indexed engine, uint8 indexed param, uint256 oldValue,
        uint256 newValue, uint256 eta, uint8 operation);
    error InvalidSetting();
    error PolicyTimelock();
    error ReserveCapExceeded();
    constructor(address safe) Ownable(safe) {}
    function renounceOwnership() public pure override { revert InvalidSetting(); }

    /// @notice op 0 proposes a loosening or applies a tightening; 1 confirms; 2 cancels.
    /// Increasing interval or minimum idle reserve is tightening, so applies immediately.
    function configure(address engine, uint8 param, uint256 value, uint8 op) external onlyOwner {
        if (engine == address(0) || param > 9 || op > 2) revert InvalidSetting();
        Setting storage s = settings[engine][param];
        if (op == 2) {
            emit PolicyChange(engine, param, s.pending, s.value, s.eta, op);
            delete s.pending; delete s.eta;
            return;
        }
        if (op == 1) {
            if (s.eta == 0 || block.timestamp < s.eta) revert PolicyTimelock();
            value = s.pending;
        }
        if ((param == 0 && value > FEE_CEILING_BPS)
            || ((param == 1 || param == 7) && (value == 0 || value > type(uint160).max))
            || ((param == 2 || param == 3 || param == 9) && value > 1e36)
            || (param == 4 && (value < 60 || value > 1 days))
            || (param == 5 && value > 1000)
            || ((param == 6 || param == 8) && value > 10000)) revert InvalidSetting();
        bool instant = param != 1 && param != 7
            && ((param == 4 || param == 6) ? value >= s.value : value <= s.value);
        if (op == 1 || instant) {
            emit PolicyChange(engine, param, s.value, value, s.eta, op);
            s.value = value; delete s.pending; delete s.eta;
            // Pre-deployment configuration is picked up by the engine constructor. For deployed
            // engines, failure rolls back both the setting and its event: identities cannot diverge.
            if (param == 7 && engine.code.length != 0)
                IReserveMarket(engine).setReserveAddress(address(uint160(value)));
        } else {
            s.pending = value; s.eta = block.timestamp + DELAY;
            emit PolicyChange(engine, param, s.value, value, s.eta, op);
        }
    }
    function feeTerms(address engine) external view returns (uint256 feeBps, address recipient) {
        return (settings[engine][0].value, address(uint160(settings[engine][1].value)));
    }
    function keeperBounds(address engine) external view returns (uint256[5] memory bounds) {
        for (uint8 i; i < 5; ++i) bounds[i] = settings[engine][i + 2].value;
    }
    function reserveTerms(address engine) external view returns (address reserveAddress, uint256 ratioBps, uint256 cap) {
        return (address(uint160(settings[engine][7].value)), settings[engine][8].value, settings[engine][9].value);
    }

    /// @notice Called after a reserve mint/transfer; failures roll back the complete inflow.
    function checkReserve(address engine) external view {
        IReserveMarket e = IReserveMarket(engine);
        uint256 reserve = e.balanceOf(address(uint160(settings[engine][7].value)));
        uint256 supply = e.totalSupply();
        if (reserve > Math.mulDiv(supply - reserve, settings[engine][8].value, 10000)
            || (supply != 0 && Math.mulDiv(reserve, e.totalNav(), supply, Math.Rounding.Ceil)
                > settings[engine][9].value)) revert ReserveCapExceeded();
    }

    /// @notice Headroom is additional reserve capital in raw quote units at current NAV/share,
    /// rounded down; zero when disabled, empty or already at/above either limit. It is indicative,
    /// not a transaction quote: price changes and mint rounding are checked at execution.
    function reserveState(address engine) external view returns (
        uint256 reserveShares, uint256 otherShares, uint256 ratioBps, uint256 absoluteCap, uint256 headroom
    ) {
        IReserveMarket e = IReserveMarket(engine);
        address reserve = address(uint160(settings[engine][7].value));
        reserveShares = e.balanceOf(reserve);
        uint256 supply = e.totalSupply();
        otherShares = supply - reserveShares;
        ratioBps = settings[engine][8].value;
        absoluteCap = settings[engine][9].value;
        uint256 limit = Math.mulDiv(otherShares, ratioBps, 10000);
        if (reserve == address(0) || supply == 0 || reserveShares >= limit) return
            (reserveShares, otherShares, ratioBps, absoluteCap, 0);
        uint256 nav = e.totalNav();
        uint256 value = Math.mulDiv(reserveShares, nav, supply, Math.Rounding.Ceil);
        if (value < absoluteCap)
            headroom = Math.min(Math.mulDiv(limit - reserveShares, nav, supply), absoluteCap - value);
    }
}
