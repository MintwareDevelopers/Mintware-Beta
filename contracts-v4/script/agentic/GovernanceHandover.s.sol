// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

interface T29Factory {
    function createProxyWithNonce(address, bytes memory, uint256) external returns (address);
    function proxyCreationCode() external view returns (bytes memory);
}
interface T29Safe {
    function VERSION() external view returns (string memory);
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function nonce() external view returns (uint256);
    function getTransactionHash(address,uint256,bytes memory,uint8,uint256,uint256,uint256,address,address,uint256) external view returns(bytes32);
    function execTransaction(address,uint256,bytes memory,uint8,uint256,uint256,uint256,address,address payable,bytes memory) external payable returns(bool);
}
interface T29Owned {
    function owner() external view returns(address);
    function pendingOwner() external view returns(address);
    function transferOwnership(address) external;
    function acceptOwnership() external;
}

/// Simulation only: no startBroadcast, private-key environment reads, or public sends.
/// Keys 2901..2903 are PUBLIC disposable simulation signers, NEVER production keys.
contract GovernanceHandover is Script {
    address internal constant FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address internal constant SINGLETON = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address public governanceSafe;
    address public treasurySafe;
    uint256 internal constant KEY_A = 2901;
    uint256 internal constant KEY_B = 2902;
    uint256 internal constant KEY_C = 2903;

    function deploySafe(uint256 salt) public returns(address safe) {
        // Read-only code hashes verified on Base Sepolia block 69975289 (roles runbook).
        require(FACTORY.codehash == 0x50c3cdc4074750a7a974204a716c999edd37482f907608d960b2b025ee0b3317, "factory codehash");
        require(SINGLETON.codehash == 0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff, "singleton codehash");
        require(keccak256(bytes(T29Safe(SINGLETON).VERSION())) == keccak256("1.4.1"), "Safe version");
        require(T29Factory(FACTORY).proxyCreationCode().length > 0, "factory interface");
        address[] memory owners = new address[](3);
        owners[0] = vm.addr(KEY_A); owners[1] = vm.addr(KEY_B); owners[2] = vm.addr(KEY_C);
        bytes memory init = abi.encodeWithSignature("setup(address[],uint256,address,bytes,address,address,uint256,address)",
            owners, 2, address(0), bytes(""), address(0), address(0), 0, address(0));
        safe = T29Factory(FACTORY).createProxyWithNonce(SINGLETON, init, salt);
        require(T29Safe(safe).getThreshold() == 2, "threshold");
        address[] memory actual = T29Safe(safe).getOwners();
        require(keccak256(abi.encode(actual)) == keccak256(abi.encode(owners)), "signers");
        require(address(uint160(uint256(vm.load(safe, bytes32(0))))) == SINGLETON, "singleton");
    }
    function safeCall(address safe, address target, bytes memory data) public {
        uint256 nonce = T29Safe(safe).nonce();
        bytes32 hash = T29Safe(safe).getTransactionHash(target,0,data,0,0,0,0,address(0),address(0),nonce);
        uint256 first = vm.addr(KEY_A) < vm.addr(KEY_B) ? KEY_A : KEY_B;
        uint256 second = first == KEY_A ? KEY_B : KEY_A;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(first, hash);
        bytes memory sig = abi.encodePacked(r,s,v);
        (v,r,s) = vm.sign(second, hash);
        require(T29Safe(safe).execTransaction(target,0,data,0,0,0,0,address(0),payable(address(0)),bytes.concat(sig,abi.encodePacked(r,s,v))), "Safe action failed");
        require(T29Safe(safe).nonce() == nonce + 1, "nonce");
    }
    /// Current policy always requires an explicit acceptance by the Safe.
    function handoverPolicy(address policy, address safe) public {
        handover(policy, safe, true);
    }
    function handover(address target, address safe, bool twoStep) public {
        require(target.code.length > 0, "target missing");
        address previous = T29Owned(target).owner();
        require(previous != address(0) && previous != safe, "owner precondition");
        vm.prank(previous); T29Owned(target).transferOwnership(safe);
        if (twoStep) {
            require(T29Owned(target).owner() == previous && T29Owned(target).pendingOwner() == safe, "pending owner");
            safeCall(safe,target,abi.encodeCall(T29Owned.acceptOwnership,()));
            require(T29Owned(target).pendingOwner() == address(0), "pending owner cleared");
        }
        require(T29Owned(target).owner() == safe, "handover incomplete");
    }
    function run() external {
        require(block.chainid == 84532 || block.chainid == 31337, "Base Sepolia simulation only");
        governanceSafe = deploySafe(2901);
        treasurySafe = deploySafe(2902);
        // Public immutable deployments; legacy role capabilities are not assumed.
        handover(0xC8D6D490Da6Fa4451311464d154A32D876a3679B, governanceSafe, false);
        handover(0xf47c43eCb582cD05D5CDCEc7f8949b2fc437198c, governanceSafe, false);
        handover(0x21094805d6176cC47E76C94d266D274E5439EAC0, governanceSafe, true);
        handover(0xEa2d7a3a52304558306480B2746D5D4624219b09, governanceSafe, false);
        handover(0x09Cda8519737a60FD16D263f94fb56237CDb7E42, governanceSafe, false);
        address pauseKey = vm.addr(2905);
        address operator = vm.addr(2904);
        address hook = 0x21094805d6176cC47E76C94d266D274E5439EAC0;
        address[3] memory guarded = [0xC8D6D490Da6Fa4451311464d154A32D876a3679B, 0xf47c43eCb582cD05D5CDCEc7f8949b2fc437198c, hook];
        for (uint256 i; i < guarded.length; ++i) {
            safeCall(governanceSafe, guarded[i], abi.encodeWithSignature("setGuardian(address)", pauseKey));
            (bool ok, bytes memory result) = guarded[i].staticcall(abi.encodeWithSignature("guardian()"));
            require(ok && abi.decode(result,(address)) == pauseKey, "guardian postcondition");
        }
        safeCall(governanceSafe, hook, abi.encodeWithSignature("proposeKeeper(address)", operator));
        (bool pendingOk, bytes memory pending) = hook.staticcall(abi.encodeWithSignature("pendingKeeper()"));
        require(pendingOk && abi.decode(pending,(address)) == operator, "hook keeper proposal");
        vm.warp(block.timestamp + 48 hours);
        safeCall(governanceSafe, hook, abi.encodeWithSignature("confirmKeeper()"));
        (bool keeperOk, bytes memory current) = hook.staticcall(abi.encodeWithSignature("keeper()"));
        require(keeperOk && abi.decode(current,(address)) == operator, "hook keeper confirmation");
        console2.log("SIMULATED governance Safe", governanceSafe);
        console2.log("SIMULATED treasury Safe", treasurySafe);
        console2.log("Guardian timelock unsupported; planned contracts and new keeper policy are covered by fork fixtures.");
    }
}
