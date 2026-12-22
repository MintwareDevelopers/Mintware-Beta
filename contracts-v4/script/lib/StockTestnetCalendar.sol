// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MintwareMarketSessions as Sessions} from "../../src/vaults/MintwareMarketSessions.sol";

/// @dev T19 reference calendar, through 2027 only. NYSE holiday dates/13:00 ET early closes:
/// https://www.nyse.com/trade/hours-calendars
/// DST: https://www.nist.gov/pml/time-and-frequency-division/popular-links/daylight-saving-time-dst
/// Reference labels: 09:30-16 Regular; 04-09:30/16-20 Extended; 20-04 Overnight, Sun-Fri ET.
/// Holidays suppress the entire reference trading day (prior 20:00 to holiday 20:00 ET).
/// Early-close reference becomes Closed at 13:00 ET; this is not an exchange trading-hours API.
library StockTestnetCalendar {
    uint256 internal constant VALID_UNTIL = 1830297600; // 2028-01-01 00:00 UTC
    function windows() internal pure returns (Sessions.Window[] memory w) {
        w = new Sessions.Window[](20);
        for (uint32 d; d < 5; ++d) {
            uint32 b = d * 1 days;
            w[4*d] = Sessions.Window(b+1 hours, b+9 hours, Sessions.Session.Overnight);
            w[4*d+1] = Sessions.Window(b+9 hours, b+14 hours+30 minutes, Sessions.Session.Extended);
            w[4*d+2] = Sessions.Window(b+14 hours+30 minutes, b+21 hours, Sessions.Session.Regular);
            w[4*d+3] = Sessions.Window(b+21 hours, b+25 hours, Sessions.Session.Extended);
        }
    }
    function transitions() internal pure returns (Sessions.Transition[] memory t) {
        t = new Sessions.Transition[](4);
        t[0] = Sessions.Transition(1772953200, 3600); // 2026-03-08T07:00:00Z
        t[1] = Sessions.Transition(1793512800, 0); // 2026-11-01T06:00:00Z
        t[2] = Sessions.Transition(1805007600, 3600); // 2027-03-14T07:00:00Z
        t[3] = Sessions.Transition(1825567200, 0); // 2027-11-07T06:00:00Z
    }
    function closures() internal pure returns (Sessions.Closure[] memory c) {
        c = new Sessions.Closure[](23);
        c[0] = Sessions.Closure(1767229200, 1767315600); // 2026-01-01 holiday
        c[1] = Sessions.Closure(1768784400, 1768870800); // 2026-01-19 holiday
        c[2] = Sessions.Closure(1771203600, 1771290000); // 2026-02-16 holiday
        c[3] = Sessions.Closure(1775174400, 1775260800); // 2026-04-03 holiday
        c[4] = Sessions.Closure(1779667200, 1779753600); // 2026-05-25 holiday
        c[5] = Sessions.Closure(1781827200, 1781913600); // 2026-06-19 holiday
        c[6] = Sessions.Closure(1783036800, 1783123200); // 2026-07-03 holiday
        c[7] = Sessions.Closure(1788739200, 1788825600); // 2026-09-07 holiday
        c[8] = Sessions.Closure(1795654800, 1795741200); // 2026-11-26 holiday
        c[9] = Sessions.Closure(1795802400, 1795827600); // 2026-11-27 early close
        c[10] = Sessions.Closure(1798135200, 1798160400); // 2026-12-24 early close
        c[11] = Sessions.Closure(1798160400, 1798246800); // 2026-12-25 holiday
        c[12] = Sessions.Closure(1798765200, 1798851600); // 2027-01-01 holiday
        c[13] = Sessions.Closure(1800234000, 1800320400); // 2027-01-18 holiday
        c[14] = Sessions.Closure(1802653200, 1802739600); // 2027-02-15 holiday
        c[15] = Sessions.Closure(1806019200, 1806105600); // 2027-03-26 holiday
        c[16] = Sessions.Closure(1811721600, 1811808000); // 2027-05-31 holiday
        c[17] = Sessions.Closure(1813276800, 1813363200); // 2027-06-18 holiday
        c[18] = Sessions.Closure(1814745600, 1814832000); // 2027-07-05 holiday
        c[19] = Sessions.Closure(1820188800, 1820275200); // 2027-09-06 holiday
        c[20] = Sessions.Closure(1827104400, 1827190800); // 2027-11-25 holiday
        c[21] = Sessions.Closure(1827252000, 1827277200); // 2027-11-26 early close
        c[22] = Sessions.Closure(1829610000, 1829696400); // 2027-12-24 holiday
    }
}
