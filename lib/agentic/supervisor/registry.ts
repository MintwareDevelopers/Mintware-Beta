import { wrappedMarket, wrappedMarketOperations } from '../wrapped-market'
import { z } from 'zod'
import config from '@/config/agentic/operations.json'
import { marketAdmissions } from '../admissions'
import { ENGINE, HOOK } from '../appraisal/policy'
import deployments from '@/config/deployments.json'
import { KIND_IDS, PRODUCT_KINDS } from '@/lib/platform/kinds'
export const audiences = ['operations', 'issuer', 'org_admin', 'engineer', 'owner_signer'] as const
export type Audience = (typeof audiences)[number]
export const skills = ['monitor', 'ops', 'appraisal', 'cardops', 'credit', 'servicing', 'deadlines'] as const
export type Skill = (typeof skills)[number]
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
export const EntrySchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    chainId: z.union([z.literal(84532), z.literal(46630)]),
    kind: z.enum(KIND_IDS),
    /** Plain name shown in the OS and alerts; the platform map reads it. */
    name: z.string().min(1).max(80).optional(),
    /** The instance's own page, when it has one. */
    href: z.string().regex(/^\/[a-z0-9/_-]*$/).optional(),
    address,
    expectations: z.object({quoteAsset: address, owner: address, codeHashes: z.array(z.string().regex(/^0x[0-9a-fA-F]{64}$/)).min(1)}).strict().optional(),
    newMarket: z.discriminatedUnion('status', [
      z.object({status: z.literal('pending')}).strict(),
      z.object({status: z.literal('launched'), engine: address, launchedAt: z.string().date(),
        deployTx: z.string().regex(/^0x[0-9a-fA-F]{64}$/)}).strict(),
    ]).optional(),
    hook: address.optional(),
    vault: address.optional(),
    skills: z
      .array(z.object({
        name: z.enum(skills),
        cadenceSecs: z.number().int().min(1),
        retryCadenceSecs: z.number().int().min(1).max(604800).optional(),
        budgetMs: z.number().int().min(1).max(120000).optional(),
      }).strict())
      .min(1),
    owners: z
      .object({
        operations: z.string().min(1),
        issuer: z.string().min(1),
        org_admin: z.string().min(1),
        engineer: z.string().min(1),
        owner_signer: z.string().min(1),
      })
      .strict(),
  })
  .strict()
  .superRefine((e, ctx) => {
    if (e.id === 'base-engine' && !e.newMarket)
      ctx.addIssue({code: 'custom', message: 'explicit Base market launch state required'})
    if (e.newMarket && (e.id !== 'base-engine' || e.kind !== 'engine' || e.chainId !== 84532 ||
      (e.newMarket.status === 'launched' && e.newMarket.engine.toLowerCase() !== e.address.toLowerCase())))
      ctx.addIssue({code: 'custom', message: 'launch state must bind to the Base engine'})
    const committed = [...config, ...wrappedMarketOperations].find(c => c.id === e.id)?.expectations
    if ((e.kind === 'engine' || e.kind === 'rwa') && (!e.expectations || !committed ||
      e.expectations.owner.toLowerCase() !== committed.owner.toLowerCase() ||
      e.expectations.quoteAsset.toLowerCase() !== committed.quoteAsset.toLowerCase() ||
      JSON.stringify(e.expectations.codeHashes.map(h => h.toLowerCase())) !== JSON.stringify(committed.codeHashes)))
      ctx.addIssue({code:'custom',message:'committed engine expectations required'})
    const wrapped = e.id === 'wrapped-market' && wrappedMarket && e.chainId === 84532 && e.kind === 'rwa' &&
      e.address.toLowerCase() === wrappedMarket.address.toLowerCase() && e.hook?.toLowerCase() === wrappedMarket.hook.toLowerCase()
    const allowed = wrapped ||
      (e.kind === 'engine'
        ? marketAdmissions[e.chainId]?.some(
            (a) => a.engine.toLowerCase() === e.address.toLowerCase(),
          )
        : e.kind === 'opening'
        ? e.chainId === 84532 &&
          e.address.toLowerCase() === deployments.testnet['base-sepolia'].MarketOpening_Example_Opening.address.toLowerCase()
        : e.kind === 'rwa'
        ? e.chainId === 84532 &&
          e.address.toLowerCase() === ENGINE.toLowerCase() &&
          e.hook?.toLowerCase() === HOOK.toLowerCase()
        : e.chainId === 84532 &&
          e.address === '0x1111111111111111111111111111111111111111' &&
          e.vault === '0x2222222222222222222222222222222222222222')
    // Which checks may run comes from the product's description; the wrapped market is a reviewed exception.
    const applicable: readonly string[] = wrapped ? ['monitor', 'ops', 'appraisal'] : PRODUCT_KINDS[e.kind].skills
    if (
      !allowed ||
      e.skills.some((s) => !applicable.includes(s.name)) ||
      new Set(e.skills.map((s) => s.name)).size !== e.skills.length
    )
      ctx.addIssue({
        code: 'custom',
        message: 'admitted testnet binding and applicable unique skills required',
      })
  })
export const RegistrySchema = z
  .array(EntrySchema)
  .min(1)
  .superRefine((entries, ctx) => {
    if (
      new Set(entries.map((e) => e.id)).size !== entries.length ||
      new Set(entries.map((e) => `${e.chainId}:${e.address.toLowerCase()}`)).size !== entries.length
    )
      ctx.addIssue({ code: 'custom', message: 'duplicate entry' })
  })
export type Entry = z.infer<typeof EntrySchema>
export const registry = RegistrySchema.parse([...config, ...wrappedMarketOperations])
