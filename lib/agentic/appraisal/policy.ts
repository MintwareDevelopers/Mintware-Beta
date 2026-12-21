import { createPublicKey } from 'node:crypto'
import { z } from 'zod'
import config from '@/config/agentic/appraisal-policy.json'
export const ENGINE = '0xf47c43eCb582cD05D5CDCEc7f8949b2fc437198c' as const
export const HOOK = '0x21094805d6176cC47E76C94d266D274E5439EAC0' as const
export const disclosure =
  'TEST FIXTURES: fictional issuer, property token and allowlist; synthetic valuation, no real asset assurance.'
export const appraiserRegistration = "Owner must register the appraiser's public key in config/agentic/appraisal-policy.json before a fresh signed valuation can be used."
export const AppraiserSchema = z.object({
  id: z.string().trim().min(1),
  publicKey: z.string().refine(value => {
    try { return /^-----BEGIN PUBLIC KEY-----/.test(value) && createPublicKey(value).asymmetricKeyType === 'ed25519' }
    catch { return false }
  }, 'Ed25519 public key required'),
  validFrom: z.number().int().nonnegative().safe(),
  validTo: z.number().int().nonnegative().safe().optional(),
}).strict().refine(a => a.validTo === undefined || a.validTo > a.validFrom, 'invalid appraiser validity window')
export const PolicySchema = z
  .object({
    version: z.string(),
    chainId: z.literal(84532),
    engine: z.literal(ENGINE),
    hook: z.literal(HOOK),
    assetId: z.literal('wcp7-fixture'),
    currency: z.literal('USDC'),
    // Legacy config field name: the off-chain relay account, not an on-chain hook role.
    expectedKeeper: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    warnWindowSecs: z.number().int().positive().max(2592000),
    maxPathSecs: z.number().int().positive().max(2592000),
    appraisers: z.array(AppraiserSchema).default([]),
  })
  .strict()
export type Policy = z.infer<typeof PolicySchema>
export const policy = PolicySchema.parse(config)
