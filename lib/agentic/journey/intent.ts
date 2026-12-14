import { z } from 'zod'
export const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((s) => !/^0x0{40}$/i.test(s))
  .transform((s) => s.toLowerCase() as `0x${string}`)
export const atomic = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,77})$/)
  .refine((s) => BigInt(s) < 2n ** 256n - 1n)
const slippageBps = z.number().int().min(1).max(500)
export const IntentSchema = z
  .discriminatedUnion('kind', [
    z
      .object({ kind: z.literal('deposit'), amount0: atomic, amount1: atomic, slippageBps })
      .strict(),
    z
      .object({
        kind: z.literal('withdraw'),
        shares: atomic.refine((s) => BigInt(s) > 0n),
        recipient: address,
        slippageBps,
      })
      .strict(),
  ])
  .refine((i) => i.kind !== 'deposit' || BigInt(i.amount0) + BigInt(i.amount1) > 0n)
export type Intent = z.infer<typeof IntentSchema>
