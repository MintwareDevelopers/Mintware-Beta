// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MWBoundedMarkRead} from "../../src/lib/MWBoundedMarkRead.sol";
import {IMarketAssetMark} from "../../src/vaults/IMarketAssetMark.sol";
import {ChainlinkUsdRatioMarketMark} from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";

contract ReadHarness {
    function read(IMarketAssetMark s) external view returns (uint256, uint64) { return MWBoundedMarkRead.latestMark(s); }
    function addr(address s, bytes4 sel) external view returns (address) { return MWBoundedMarkRead.addressValue(s, sel); }
}

/// Raw-returning source: returns exactly `payload` (or reverts with it).
contract RawSource {
    bytes public payload;
    bool public fail;
    uint256 public burn;
    function set(bytes memory p, bool f, uint256 b) external { payload = p; fail = f; burn = b; }
    fallback() external {
        uint256 g = burn;
        if (g != 0) { uint256 x; while (gasleft() > 1000) { unchecked { ++x; } } }
        bytes memory p = payload;
        if (fail) assembly ("memory-safe") { revert(add(p, 32), mload(p)) }
        assembly ("memory-safe") { return(add(p, 32), mload(p)) }
    }
}

/// OCR2-style aggregator: answer in storage, several cold slots per read.
contract OcrAggregator {
    struct Transmission { int192 answer; uint32 observationsTimestamp; uint32 transmissionTimestamp; }
    uint32 hotEpochRound; uint8 hotOther; address checker;
    mapping(uint32 => Transmission) transmissions;
    uint8 public constant decimals = 8;
    function set(int192 a, uint32 t) external { hotEpochRound = 7; transmissions[7] = Transmission(a, t, t); }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        uint32 r = hotEpochRound; require(checker == address(0) || hotOther == 0);
        Transmission memory tr = transmissions[r];
        return (r, tr.answer, tr.observationsTimestamp, tr.transmissionTimestamp, r);
    }
}
/// EACAggregatorProxy-style: phase + aggregator lookups in storage, then forwards.
contract FeedProxy {
    struct Phase { uint16 id; OcrAggregator aggregator; }
    Phase current; address accessController; mapping(uint16 => OcrAggregator) phaseAggregators;
    constructor(OcrAggregator a) { current = Phase(1, a); phaseAggregators[1] = a; }
    function decimals() external view returns (uint8) { return current.aggregator.decimals(); }
    function latestRoundData() external view returns (uint80 r, int256 a, uint256 s, uint256 u, uint80 ar) {
        require(accessController == address(0));
        Phase memory p = current;
        (r, a, s, u, ar) = p.aggregator.latestRoundData();
        r = uint80(uint256(p.id) << 64 | r); ar = r;
    }
}

contract T7bReview is Test {
    ReadHarness h;
    RawSource src;
    address asset = address(0x1000);
    address quote = address(0x2000);

    function setUp() public {
        vm.warp(30 days);
        h = new ReadHarness();
        src = new RawSource();
    }

    function _read() internal view returns (bool ok, uint256 p, uint64 t) {
        try h.read(IMarketAssetMark(address(src))) returns (uint256 a, uint64 b) { return (true, a, b); }
        catch (bytes memory err) {
            assertEq(bytes4(err), MWBoundedMarkRead.MarkUnavailable.selector);
            return (false, 0, 0);
        }
    }

    function test_exact_64_bytes_decoded() public {
        src.set(abi.encode(uint256(123e18), uint256(block.timestamp)), false, 0);
        (bool ok, uint256 p, uint64 t) = _read();
        assertTrue(ok); assertEq(p, 123e18); assertEq(t, block.timestamp);
    }

    function test_wrong_sizes_dirty_timestamp_reverts_gasburn_nocode_unavailable() public {
        bytes[5] memory bad = [
            abi.encode(uint256(1), uint256(block.timestamp), uint256(0)),        // 96 bytes (extra)
            abi.encode(uint256(1)),                                              // 32 bytes
            bytes(""),                                                           // empty
            abi.encodePacked(abi.encode(uint256(1), uint256(block.timestamp)), bytes1(0)), // 65 bytes
            abi.encode(uint256(1), uint256(1) << 64)                             // ts > uint64
        ];
        for (uint256 i; i < bad.length; ++i) {
            src.set(bad[i], false, 0);
            (bool ok,,) = _read(); assertFalse(ok);
        }
        src.set(abi.encode(uint256(1), uint256(block.timestamp)), true, 0); // revert with a valid-looking body
        (bool ok2,,) = _read(); assertFalse(ok2);
        src.set(abi.encode(uint256(1), uint256(block.timestamp)), false, 1); // burns gas, then would return
        uint256 g = gasleft();
        (bool ok3,,) = _read(); assertFalse(ok3);
        assertLt(g - gasleft(), 200_000, "bounded");
        (bool ok4,) = address(h).staticcall(abi.encodeCall(h.read, (IMarketAssetMark(address(0xdead)))));
        assertFalse(ok4);
        // huge revert / success payloads are not copied
        src.set(new bytes(400_000), false, 0); g = gasleft(); (bool ok5,,) = _read(); assertFalse(ok5);
        src.set(new bytes(400_000), true, 0); (bool ok6,,) = _read(); assertFalse(ok6);
    }

    function test_addressValue_rejects_dirty_high_bits_and_wrong_size() public {
        src.set(abi.encode(uint256(uint160(asset))), false, 0);
        assertEq(h.addr(address(src), bytes4(0x12345678)), asset);
        src.set(abi.encode(uint256(uint160(asset)) | (uint256(1) << 200)), false, 0);
        assertEq(h.addr(address(src), bytes4(0x12345678)), address(0));
        src.set(abi.encode(uint256(uint160(asset)), uint256(0)), false, 0);
        assertEq(h.addr(address(src), bytes4(0x12345678)), address(0));
    }

    /// Realistic cold read: ratio mark over two EAC-style proxies + OCR2 aggregators + sequencer feed.
    function test_chainlink_style_ratio_mark_fits_cap_cold() public {
        OcrAggregator a = new OcrAggregator(); OcrAggregator q = new OcrAggregator(); OcrAggregator s = new OcrAggregator();
        a.set(int192(250e8), uint32(block.timestamp)); q.set(int192(1e8), uint32(block.timestamp));
        s.set(0, uint32(block.timestamp - 2 days));
        FeedProxy pa = new FeedProxy(a); FeedProxy pq = new FeedProxy(q); FeedProxy ps = new FeedProxy(s);
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(uint8(18), false), asset);
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken", abi.encode(uint8(6), false), quote);
        ChainlinkUsdRatioMarketMark m = new ChainlinkUsdRatioMarketMark(asset, quote, address(pa), address(pq), address(ps), 3600);
        address[7] memory cold = [address(m), address(pa), address(pq), address(ps), address(a), address(q), address(s)];
        for (uint256 i; i < cold.length; ++i) vm.cool(cold[i]);
        uint256 g = gasleft();
        (uint256 p,) = m.latestMark();
        uint256 used = g - gasleft();
        emit log_named_uint("cold ratio-mark read gas (incl. ~2.6k outer call)", used);
        assertGt(p, 0);
        for (uint256 i; i < cold.length; ++i) vm.cool(cold[i]);
        (uint256 p2,) = h.read(IMarketAssetMark(address(m)));
        assertEq(p2, p, "bounded read sees the same price");
        assertLt(used, 100_000);
    }
}
