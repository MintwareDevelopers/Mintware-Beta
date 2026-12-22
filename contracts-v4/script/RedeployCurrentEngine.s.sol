// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {DeployMarketEngine} from "./DeployMarketEngine.s.sol";
import {MintwareMarketEngine} from "../src/vaults/MintwareMarketEngine.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {console2} from "forge-std/Script.sol";

interface ICurrentTestFaucet { function mint(address token, address to, uint256 amount) external returns (uint256); }
interface ICurrentFaucetToken { function owner() external view returns (address); }

/// @notice New engine on an existing test pool. No calls to the old engine or its positions.
contract RedeployCurrentEngine is DeployMarketEngine {
    function run() public override returns (MintwareMarketEngine engine) {
        require(vm.envBool("MARKET_KEYLESS"), "Privy simulation only");
        engine = super.run(); // module/chain/config checks precede every broadcast step
        address owner = vm.envAddress("MARKET_OWNER");
        require(engine.owner() == owner, "sender must own and seed");
        uint256 amount0 = vm.envUint("MARKET_SEED0");
        uint256 amount1 = vm.envUint("MARKET_SEED1");
        vm.startBroadcast(owner);
        if (vm.envBool("MARKET_AAVE_FAUCET")) {
            require(block.chainid == 84532
                && address(engine.token0()) == 0x54114591963CF60EF3aA63bEfD6eC263D98145a4
                && address(engine.token1()) == 0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f, "Aave test tokens only");
            address faucet = ICurrentFaucetToken(address(engine.token1())).owner();
            require(ICurrentFaucetToken(address(engine.token0())).owner() == faucet, "token faucet changed");
            _mintShortfall(faucet, engine.token0(), owner, amount0);
            _mintShortfall(faucet, engine.token1(), owner, amount1);
        }
        engine.activate();
        require(engine.token0().approve(address(engine), amount0), "approve token0");
        require(engine.token1().approve(address(engine), amount1), "approve token1");
        engine.deposit(amount0, amount1, 1);
        engine.deployLiquidity(vm.envUint("MARKET_LP0"), vm.envUint("MARKET_LP1"), false, 0, 0, 0, 1);
        if (vm.envBool("MARKET_AAVE_FAUCET")) {
            // Preserve the lending launch's final sweep into the adapters, leaving rounding dust.
            uint256 cash0 = engine.token0().balanceOf(address(engine));
            uint256 cash1 = engine.token1().balanceOf(address(engine));
            if (cash0 > 10 || cash1 > 10) engine.allocateIdle(cash0 > 10 ? cash0 - 10 : 0, cash1 > 10 ? cash1 - 10 : 0);
        }
        // Role identities are always delayed by the policy, even on a new installation.
        engine.policy().configure(address(engine), 1, uint160(owner), 0);
        engine.policy().configure(address(engine), 7, uint160(owner), 0);
        vm.stopBroadcast();
        require(engine.activated() && engine.totalSupply() > 0 && engine.positionLiquidity() > 0, "seed verification");
        if (vm.envBool("MARKET_AAVE_FAUCET")) {
            require(engine.adapter1().totalAssets() * 10 >= engine.totalNav(), "less than a tenth is lent");
        }
        console2.log("total_supply", engine.totalSupply());
        console2.log("LAUNCH_OK");
    }

    function _mintShortfall(address faucet, IERC20 token, address owner, uint256 required) private {
        uint256 balance = token.balanceOf(owner);
        if (balance < required) ICurrentTestFaucet(faucet).mint(address(token), owner, required - balance);
        require(token.balanceOf(owner) >= required, "Aave faucet did not cover token shortfall");
    }
}
