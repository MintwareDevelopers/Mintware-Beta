import { parseAbi } from 'viem'

/** Review ABI subset from contracts-v4/src/rwa/MintwareRwaAppraisalHook.sol,
 * vaults/MintwareMarketEngineCore.sol and vaults/MintwareMarketLifecycleModule.sol.
 * Named inputs are retained for human review; unknown selectors fail closed. */
export const PREPARED_ACTION_ABI = parseAbi([
  'function postAppraisal(int24 tick,uint64 observation,bytes32 reportHash,uint64 expiry,uint256 nonce,bytes signature)',
  'function recenter(uint128 minLiquidity)',
  'function allocateIdle(uint256 amount0,uint256 amount1)',
  'function deployLiquidity(uint256 amount0,uint256 amount1,bool zeroForOne,uint256 amountIn,uint256 minAmountOut,uint160 sqrtPriceLimitX96,uint128 minLiquidity) returns (uint128,uint256,uint256)',
  'function keeperAllocateIdle(uint256 amount0,uint256 amount1,bytes32 reasonCode,bytes32 decisionHash)',
  'function keeperDeployLiquidity(uint256 amount0,uint256 amount1,bool zeroForOne,uint256 amountIn,uint256 minAmountOut,uint160 sqrtPriceLimitX96,uint128 minLiquidity,bytes32 reasonCode,bytes32 decisionHash) returns (uint128,uint256,uint256)',
])
