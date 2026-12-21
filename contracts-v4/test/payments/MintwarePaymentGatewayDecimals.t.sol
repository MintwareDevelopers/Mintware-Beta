// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @dev Constructor-only fixture: the gateway must read the asset, never vault share decimals.
contract GatewayAssetFixture {
    address public immutable asset;
    constructor(address asset_) { asset = asset_; }
}

contract MintwarePaymentGatewayDecimalsTest is Test {
    function _deploy(uint8 decimals) internal returns (MintwarePaymentGateway) {
        MockERC20 token = new MockERC20("Asset", "ASSET", decimals);
        GatewayAssetFixture vault = new GatewayAssetFixture(address(token));
        return new MintwarePaymentGateway(address(vault), address(this));
    }

    function test_zeroAnd36DecimalBoundaries() public {
        MintwarePaymentGateway gateway = _deploy(0);
        assertEq(gateway.assetDecimals(), 0);
        assertEq(gateway.DEFAULT_REFILL_CAP(), 1_000);
        assertEq(gateway.MAX_REFILL_CAP(), 1_000_000);
        gateway = _deploy(36);
        assertEq(gateway.assetDecimals(), 36);
        assertEq(gateway.DEFAULT_REFILL_CAP(), 1e39);
        assertEq(gateway.MAX_REFILL_CAP(), 1e42);
    }

    function testFuzz_capsScaleAcrossSupportedDecimals(uint8 raw) public {
        uint8 decimals = uint8(bound(raw, 0, 36));
        MintwarePaymentGateway gateway = _deploy(decimals);
        assertEq(gateway.assetDecimals(), decimals);
        assertEq(gateway.DEFAULT_REFILL_CAP(), 1_000 * 10 ** uint256(decimals));
        assertEq(gateway.MAX_REFILL_CAP(), 1_000_000 * 10 ** uint256(decimals));
    }

    function testFuzz_rejectUnsupportedDecimals(uint8 raw) public {
        uint8 decimals = uint8(bound(raw, 37, 255));
        MockERC20 token = new MockERC20("Asset", "ASSET", decimals);
        GatewayAssetFixture vault = new GatewayAssetFixture(address(token));
        vm.expectRevert(abi.encodeWithSelector(MintwarePaymentGateway.UnsupportedAssetDecimals.selector, decimals));
        new MintwarePaymentGateway(address(vault), address(this));
    }

    function test_rejectRevertingDecimals() public {
        MockERC20 token = new MockERC20("Asset", "ASSET", 6);
        GatewayAssetFixture vault = new GatewayAssetFixture(address(token));
        vm.mockCallRevert(address(token), abi.encodeWithSignature("decimals()"), "metadata unavailable");
        vm.expectRevert(bytes("metadata unavailable"));
        new MintwarePaymentGateway(address(vault), address(this));
    }

    function test_rejectMissingDecimals() public {
        // The fixture has code but no decimals() selector or fallback.
        GatewayAssetFixture token = new GatewayAssetFixture(address(0));
        GatewayAssetFixture vault = new GatewayAssetFixture(address(token));
        vm.expectRevert();
        new MintwarePaymentGateway(address(vault), address(this));
    }

    function test_rejectEmptyShortOrNonUint8Decimals() public {
        MockERC20 token = new MockERC20("Asset", "ASSET", 6);
        GatewayAssetFixture vault = new GatewayAssetFixture(address(token));
        bytes[3] memory responses = [bytes(""), hex"06", abi.encode(uint256(256))];
        for (uint256 i; i < responses.length; ++i) {
            vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), responses[i]);
            vm.expectRevert();
            new MintwarePaymentGateway(address(vault), address(this));
        }
    }

    function test_rejectAssetWithoutCode() public {
        GatewayAssetFixture vault = new GatewayAssetFixture(address(0x1234));
        vm.expectRevert();
        new MintwarePaymentGateway(address(vault), address(this));
    }
}
