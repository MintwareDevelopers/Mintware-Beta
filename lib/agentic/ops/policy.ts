import { z } from 'zod'
import policies from '@/config/agentic/ops-policy.json'
export const amount = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .refine((v) => /^(0|[1-9][0-9]*)$/.test(v) && BigInt(v) < 1n << 256n)
const bps = z.number().int().min(0).max(10000)
export const PolicySchema = z
  .object({
    venueTargets: z.record(z.string().regex(/^0x[0-9a-f]{40}$/), z.record(z.string().regex(/^0x[0-9a-f]{40}$/), bps)).optional(),
    version: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
    targetIdleBps: bps,
    keeperMaxActionQuote: amount.optional(),
    keeperMaxPeriodQuote: amount.optional(),
    keeperMinInterval: z.number().int().min(60).max(86400).optional(),
    minimumDeployQuote: amount,
    harvestThresholdQuote: amount,
    swapSlippageBps: bps.min(1).max(1000),
    liquidityToleranceBps: bps.max(5000),
    maxActionsPerCycle: z.number().int().min(1).max(10),
  })
  .strict()
export type Policy = z.infer<typeof PolicySchema>
export function policyFor(
  chainId: number,
  engine: string,
  file: unknown = policies,
): Policy | null {
  const parsed = z.record(z.string().regex(/^\d+:0x[0-9a-f]{40}$/), PolicySchema).safeParse(file)
  return parsed.success ? parsed.data[`${chainId}:${engine.toLowerCase()}`] ?? null : null
}
