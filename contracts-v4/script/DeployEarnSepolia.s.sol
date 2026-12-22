// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import { IERC20Metadata } from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import { Script, console2 } from "forge-std/Script.sol";
import { MintwareYieldVault } from "../src/payments/MintwareYieldVault.sol";
import { MintwarePaymentGateway } from "../src/payments/MintwarePaymentGateway.sol";
import { MintwareIdleYieldAdapter } from "../src/vaults/MintwareIdleYieldAdapter.sol";
import { MintwareERC4626YieldAdapter } from "../src/vaults/MintwareERC4626YieldAdapter.sol";

/// @notice Base Sepolia Earn lane deployment. Use --broadcast only against a local rehearsal node
///         or when an explicitly authorized Sepolia deployment is intended. Reads no dotenv files.
contract DeployEarnSepolia is Script {

    function run() external {
        require(block.chainid == 84532, "Base Sepolia only");
        uint256 privateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(privateKey);
        address asset = vm.envAddress("EARN_ASSET");
        address admin = vm.envOr("EARN_ADMIN", deployer);
        address relayer = vm.envOr("EARN_RELAYER", admin);
        address pauser = vm.envOr("EARN_PAUSER", admin);
        address member = vm.envAddress("EARN_CAP_MEMBER");
        uint8 decimals = IERC20Metadata(asset).decimals();
        require(decimals <= 36, "unsupported asset decimals");
        uint256 unit = 10 ** uint256(decimals);
        uint256 globalCap = vm.envOr("EARN_GLOBAL_REFILL_CAP", 500 * unit);
        uint256 userCap = vm.envOr("EARN_USER_REFILL_CAP", 100 * unit);
        require(
            asset != address(0) && admin != address(0) && relayer != address(0)
                && pauser != address(0),
            "zero config"
        );
        // This single-signer script configures the gateway as its admin.
        require(admin == deployer, "EARN_ADMIN must be broadcaster for configuration");
        require(member != address(0), "EARN_CAP_MEMBER required");
        EarnDeploymentConfig.validateCaps(unit, globalCap, userCap);

        string memory mode = vm.envOr("EARN_ADAPTER_MODE", string("idle"));
        address adapter;
        MintwareYieldVault vault;
        MintwarePaymentGateway gateway;

        vm.startBroadcast(privateKey);
        if (keccak256(bytes(mode)) == keccak256("idle")) {
            uint256 idleCap = vm.envOr("EARN_IDLE_DEPOSIT_CAP", 10_000 * unit);
            MintwareIdleYieldAdapter idle =
                new MintwareIdleYieldAdapter(asset, address(0), deployer, idleCap);
            adapter = address(idle);
            vault = new MintwareYieldVault(asset, adapter, deployer);
            idle.setVault(address(vault));
        } else if (keccak256(bytes(mode)) == keccak256("erc4626")) {
            address source = vm.envAddress("EARN_YIELD_SOURCE");
            MintwareERC4626YieldAdapter erc4626 =
                new MintwareERC4626YieldAdapter(asset, source, address(0), deployer);
            adapter = address(erc4626);
            vault = new MintwareYieldVault(asset, adapter, deployer);
            erc4626.setVault(address(vault));
        } else {
            revert("EARN_ADAPTER_MODE must be idle or erc4626");
        }

        gateway = new MintwarePaymentGateway(address(vault), admin);
        vault.setGateway(address(gateway));
        // These calls propose new roles; the bootstrap admin already holds both roles.
        // Admin must call applyRoleGrant(role, account) at/after roleGrantEta (48h).
        gateway.grantRole(gateway.RELAYER_ROLE(), relayer);
        gateway.grantRole(gateway.PAUSER_ROLE(), pauser);
        gateway.setGlobalCap(globalCap);
        gateway.setUserCap(member, userCap);
        vm.stopBroadcast();

        console2.log("EARN_DEPLOY_PASS");
        console2.log("relayer_grant_eta", gateway.roleGrantEta(gateway.RELAYER_ROLE(), relayer));
        console2.log("pauser_grant_eta", gateway.roleGrantEta(gateway.PAUSER_ROLE(), pauser));
        console2.log("Apply each nonzero role proposal after its ETA; then verify with EARN_ROLES_APPLIED=true.");
        console2.log("asset", asset);
        console2.log("adapter_mode", mode);
        console2.log("adapter", adapter);
        console2.log("vault", address(vault));
        console2.log("gateway", address(gateway));
        console2.log("deployer_owner", deployer);
        console2.log("admin", admin);
        console2.log("relayer", relayer);
        console2.log("pauser", pauser);
        console2.log("cap_member", member);
        console2.log("global_cap", globalCap);
        console2.log("user_cap", userCap);
    }
}

/// @dev Shared with offline deployment-configuration regressions.
library EarnDeploymentConfig {
    function validateCaps(uint256 unit, uint256 globalCap, uint256 userCap) internal pure {
        require(globalCap <= 1_000_000 * unit && userCap <= 1_000_000 * unit,
            "cap exceeds contract maximum");
        require(globalCap <= 1_000 * unit && userCap <= 1_000 * unit,
            "cap increase needs 48h timelock");
    }
}
