// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Script, console} from "forge-std/Script.sol";
import {MintwareMultiVenueYieldAdapter} from "../src/vaults/MintwareMultiVenueYieldAdapter.sol";
/// @notice Local simulation only: no broadcast cheatcodes. Bind children, propose trust, wait 48h,
/// confirm trust and configure caps before allocating. Never run this script with --broadcast.
contract DeployMultiVenueAdapter is Script {
    function run() external returns (MintwareMultiVenueYieldAdapter adapter) {
        require(block.chainid == 31337, "local fork only");
        adapter = new MintwareMultiVenueYieldAdapter(vm.envAddress("MV_ASSET"), vm.envAddress("MV_ENGINE"), vm.envAddress("MV_OWNER"));
        console.log("Simulated multi-venue adapter", address(adapter));
    }
}
