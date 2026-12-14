import { z } from 'zod'

const fee = z.number().int().min(0).max(50_000)
export const LiquidFeeConfigSchema = z.object({
  coreBandTicks: z.number().int().min(1).max(7000),
  specBandTicks: z.number().int().min(1).max(7000),
  towardFeePips: fee, coreFeePips: fee, specFeePips: fee, maxFeePips: fee,
  maxMarkAge: z.number().int().min(1).max(400 * 86400),
  blockUnavailable: z.boolean(), blockOutsideSpec: z.boolean(),
  mevPipsPerGwei: fee, mevCapPips: fee,
}).strict()
export type LiquidFeeConfig = z.infer<typeof LiquidFeeConfigSchema>
export const defaultLiquidFees: LiquidFeeConfig = {
  coreBandTicks: 500, specBandTicks: 1500, towardFeePips: 500,
  coreFeePips: 3000, specFeePips: 10000, maxFeePips: 50000, maxMarkAge: 90000,
  blockUnavailable: false, blockOutsideSpec: false, mevPipsPerGwei: 0, mevCapPips: 0,
}
export function liquidConfigValid(c: LiquidFeeConfig) {
  return c.coreBandTicks < c.specBandTicks && c.towardFeePips <= c.coreFeePips &&
    c.coreFeePips <= c.specFeePips && c.specFeePips <= c.maxFeePips
}
export const liquidFeeExplanation = 'Swap fees rise when trades push the price away from the reference price. Fees accrue to pool LPs; Mintware receives its configured share when the engine collects trading fees.'
