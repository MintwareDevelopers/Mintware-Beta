import { formatUnits } from 'viem'
import type { OpsSnapshot } from './state'

/** An operator procedure, never executable calldata. Recentring a range cannot move spot. */
export function bandRemedy(s: OpsSnapshot) {
  const mark = BigInt(s.markQuote), spot = BigInt(s.spotQuote)
  if (s.chainId !== 84532 || mark <= 0n || spot <= 0n || !s.admitted || s.errors.length ||
      !s.sequencerHealthy || s.paused || !s.activated ||
      (spot > mark ? spot - mark : mark - spot) * 10000n <= mark * BigInt(s.bandBps)) return null
  const lower = (mark * BigInt(10000 - s.bandBps) + 9999n) / 10000n
  const upper = mark * BigInt(10000 + s.bandBps) / 10000n
  const decimals = s.balances[s.quoteIndex].decimals
  const nonQuote = s.balances[1 - s.quoteIndex].token
  const quote = s.balances[s.quoteIndex].token
  const input = spot < mark ? quote : nonQuote
  const output = spot < mark ? nonQuote : quote
  return {
    kind: 'operator_step' as const, chainId: s.chainId, engine: s.engine,
    snapshotBlock: s.block, expiresAt: s.timestamp * 1000 + 900000, targetQuote: s.markQuote,
    permittedQuote: {min: String(lower), max: String(upper)}, inputToken: input, outputToken: output,
    keeperLimits: s.keeper ?? null, executable: false as const,
    title: `Prepared operator step for Base Sepolia engine ${s.engine}: quote and simulate a testnet swap of ${input} for ${output} toward mark ${formatUnits(mark, decimals)}; final pool price must be between ${formatUnits(lower, decimals)} and ${formatUnits(upper, decimals)} quote tokens per asset. Size with the current pool's initialized ticks and liquidity; require a fresh mark, explicit maximum input, minimum output and sqrt-price limit. ${s.keeper ? `Keeper action cap ${s.keeper.actionQuote} quote base units; period cap ${s.keeper.periodQuote}, already used ${s.keeper.rollingQuote}; slippage cap ${s.keeper.slippageBps} bps; reserve floor ${s.keeper.reserveBps} bps; interval ${s.keeper.interval} seconds.` : 'Keeper limits unavailable: stop until the operator verifies current on-chain bounds.'} Operator must review the simulation and sign separately. Re-read the band and rerun ops after execution.`,
  }
}
