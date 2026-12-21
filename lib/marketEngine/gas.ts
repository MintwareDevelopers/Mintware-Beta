/** EIP-150 exit probes require more gas available than the transaction consumes.
 * Ordinary withdrawals need about 1.26M; retain higher estimates for expensive sources.
 */
export const MIN_ENGINE_WITHDRAW_GAS = 1_400_000n
export function engineWithdrawGas(estimate: bigint): bigint {
  return estimate < MIN_ENGINE_WITHDRAW_GAS ? MIN_ENGINE_WITHDRAW_GAS : estimate
}
