import { z } from 'zod'
import config from '@/config/agentic/cardops-policy.json'
import { amount } from '../ops/policy'
export const integer = z.number().int().safe().nonnegative()
export const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((s) => s.toLowerCase() as `0x${string}`)
export const PolicySchema = z
  .object({
    version: z.literal('cardops-v1'),
    serviceLevelBps: integer.min(5000).max(9999),
    lowBps: integer.min(1).max(9999),
    highBps: integer.min(10001).max(20000),
    maxRefillsPerDay: integer.min(1).max(100),
    dailyAmountCap: amount.refine((s) => BigInt(s) > 0n),
    minMovement: amount.refine((s) => BigInt(s) > 0n),
    defaultTarget: amount.refine((s) => BigInt(s) > 0n),
    anomalyBps: integer.min(10000).max(50000),
    liquidityFloor: amount,
    balanceTolerance: amount,
    minSamples: integer.min(2).max(5000),
    retuneSettles: integer.min(1).max(5000),
    windowSecs: integer.min(86400).max(2592000),
    alphaBps: integer.min(1).max(10000),
  })
  .strict()
export type Policy = z.infer<typeof PolicySchema>
export const policy = PolicySchema.parse(config)
