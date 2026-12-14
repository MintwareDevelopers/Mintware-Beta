import { z } from 'zod'
export const NavPolicySchema = z.object({
  assetId: z.string().min(1), currency: z.string().min(1), administrator: z.string().min(1), signer: z.string().min(1),
  publicKey: z.string().min(1), cadenceSecs: z.number().int().positive().max(31536000),
  deviationBps: z.number().int().min(0).max(10000), wrapper: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
}).strict()
export type NavPolicy = z.infer<typeof NavPolicySchema>
