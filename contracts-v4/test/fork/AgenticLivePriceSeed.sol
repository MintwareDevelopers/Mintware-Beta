// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { BalanceDelta } from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import { ModifyLiquidityParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Testnet counterparty position, exclusively controlled by its funder.
/// Unlike PoolModifyLiquidityTest, another caller cannot remove the owner's liquidity.
contract AgenticLivePriceSeed {
    IPoolManager public immutable manager;
    address public immutable owner;

    constructor(IPoolManager manager_, address owner_) {
        manager = manager_;
        owner = owner_;
    }

    function modify(PoolKey calldata key, int24 lower, int24 upper, int128 delta) external {
        require(msg.sender == owner, "owner only");
        manager.unlock(abi.encode(key, lower, upper, delta));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(manager), "manager only");
        (PoolKey memory key, int24 lower, int24 upper, int128 amount) =
            abi.decode(data, (PoolKey, int24, int24, int128));
        (BalanceDelta delta,) =
            manager.modifyLiquidity(
                key, ModifyLiquidityParams(lower, upper, amount, bytes32(0)), ""
            );
        settle(key.currency0, delta.amount0());
        settle(key.currency1, delta.amount1());
        return "";
    }

    function settle(Currency currency, int128 amount) private {
        if (amount < 0) {
            manager.sync(currency);
            require(
                IERC20(Currency.unwrap(currency))
                    .transferFrom(owner, address(manager), uint256(-int256(amount))),
                "transfer"
            );
            manager.settle();
        } else if (amount > 0) {
            manager.take(currency, owner, uint128(amount));
        }
    }
}
