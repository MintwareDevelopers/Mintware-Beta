import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { AssetVersionSchema } from '../domain'
import { agenticChains, assertLocalForkRpc, type AgenticChain } from '../chains'
import { address } from '../journey/intent'

const chain = z.object({ chainId: z.number().int().positive().safe(), rpcUrl: z.string().url(),
  marketTrust: z.object({ engine: address, owner: address, quoteAsset: address, codeHashes: z.array(z.string().regex(/^0x[a-fA-F0-9]{64}$/)).readonly(),
    ownedCodeHashes: z.array(z.string()).readonly(), ownedVersions: z.record(z.number().int().positive()) }).nullable(),
}).strict()
export const BundleSchema = z.object({
  label: z.string().min(1), assets: z.array(z.object({ name: z.string(), symbol: z.string(), asset: AssetVersionSchema }).strict()),
  chains: z.array(chain), admissions: z.array(z.object({ chainId: z.number().int().positive().safe(), engine: address,
    kind: z.enum(['hookless', 'owned_pool']), admittedBy: z.string(), admittedAt: z.string(), note: z.string() }).strict()),
  monitorDatabaseUrl: z.string().optional(), recordedDocuments: z.array(z.unknown()).optional(),
}).strict().superRefine((bundle, ctx) => {
  const keys = bundle.assets.map(a => `${a.asset.assetId}:${a.asset.version}`)
  if (new Set(keys).size !== keys.length || new Set(bundle.assets.map(a => a.asset.tenantId)).size > 1)
    ctx.addIssue({ code: 'custom', message: 'ambiguous_assets' })
  if (new Set(bundle.chains.map(c => c.chainId)).size !== bundle.chains.length)
    ctx.addIssue({ code: 'custom', message: 'duplicate_chain' })
  for (const c of bundle.chains) {
    try {
      if (!agenticChains[c.chainId]) throw Error()
      const url = new URL(c.rpcUrl)
      if (!['http:', 'https:'].includes(url.protocol)) throw Error()
      if (agenticChains[c.chainId].kind === 'local-fork') assertLocalForkRpc(c.rpcUrl)
    } catch { ctx.addIssue({ code: 'custom', message: 'invalid_chain' }) }
  }
  if (bundle.monitorDatabaseUrl) {
    try { localDatabase(bundle.monitorDatabaseUrl) }
    catch { ctx.addIssue({ code: 'custom', message: 'local_database_required' }) }
  }
})
export type Bundle = z.infer<typeof BundleSchema>
export function localDatabase(value: string) {
  const u = new URL(value)
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || u.hostname !== '127.0.0.1' || u.search || u.hash) throw Error('local_database_required')
  return { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1) }
}
export function chainsFor(bundle: Bundle): Record<number, AgenticChain> {
  return Object.fromEntries(bundle.chains.map(c => [c.chainId, { ...agenticChains[c.chainId], ...c }]))
}
export async function loadBundle(dir: string) {
  try { return BundleSchema.parse(JSON.parse(await readFile(join(dir, 'bundle.json'), 'utf8'))) }
  catch { throw Error('invalid_data_bundle') }
}
export async function writeBundle(dir: string, bundle: Bundle) {
  const checked = BundleSchema.parse(bundle)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'bundle.json'), JSON.stringify(checked, null, 2) + '\n', { mode: 0o600 })
}
