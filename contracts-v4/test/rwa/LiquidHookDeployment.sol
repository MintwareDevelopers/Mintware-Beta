// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {HookMiner} from "@uniswap/v4-hooks-public/src/utils/HookMiner.sol";

/// @dev Same CREATE2/flag algorithm as HookMiner, hashing the large init code only once.
/// HookMiner.find copies init code on each iteration and can exhaust test memory for this hook.
/// The selected address is independently checked with the upstream computeAddress helper.
library LiquidHookDeployment {
    function deploy(bytes memory code, bytes memory args) internal returns(address deployed) {
        bytes memory init=abi.encodePacked(code,args);
        bytes32 hash=keccak256(init);
        uint160 flags=Hooks.BEFORE_INITIALIZE_FLAG|Hooks.BEFORE_ADD_LIQUIDITY_FLAG|
            Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG|Hooks.BEFORE_SWAP_FLAG|Hooks.AFTER_SWAP_FLAG;
        // Reuse the 85-byte CREATE2 preimage; only its salt changes between candidates.
        bytes memory buf = abi.encodePacked(bytes1(0xff), address(this), bytes32(0), hash);
        for(uint256 i;i<160444;++i) {
            bytes32 salt=bytes32(i);
            assembly ("memory-safe") { mstore(add(buf, 53), i) }
            address predicted=address(uint160(uint256(keccak256(buf))));
            if(uint160(predicted)&Hooks.ALL_HOOK_MASK!=flags || predicted.code.length!=0) continue;
            require(predicted==HookMiner.computeAddress(address(this),i,init),"HookMiner address mismatch");
            assembly ("memory-safe") { deployed:=create2(0,add(init,32),mload(init),salt) }
            require(deployed==predicted,"hook CREATE2 failed");
            return deployed;
        }
        revert("hook salt not found");
    }
}
