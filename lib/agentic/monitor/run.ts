import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { SourceSchema } from '../sources'
import { readJourneyPlan } from '../journey/artifact'
import { monitorContext, recordMonitor } from './repository'
import { readMonitor, type MonitorContext } from './read'
const wrapperAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(v => v as `0x${string}`)
const Config = z.object({ wrappers: z.array(z.object({wrapper:wrapperAddress, underlying:wrapperAddress, fromBlock:z.string().regex(/^\d+$/), accounts:z.array(wrapperAddress), assetId:z.string().optional()}).strict()).optional(), liquidPools: z.array(z.object({ engine: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(v => v as `0x${string}`), hook: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(v => v as `0x${string}`), fromBlock: z.string().regex(/^\d+$/) }).strict()).optional(), watches: z.record(z.string().regex(/^0x[0-9a-f]{40}$/), z.array(z.string().regex(/^0x[0-9a-f]{40}$/))).optional(), identities: z.record(SourceSchema).optional(), supplyPolicies: z.record(SourceSchema).optional(), documents: z.record(z.array(SourceSchema)).optional() }).strict()
export async function runMonitor(chainId: number, record = false) {
  const tenant = process.env.AGENTIC_MONITOR_TENANT_ID
  if (record && !tenant) throw Error('monitor_tenant_required')
  const context: MonitorContext = tenant ? await monitorContext(tenant, chainId) : { assets: [], plans: [], findings: [], previous: {} }
  for (const p of context.plans) {
    const plan = await readJourneyPlan(p.digest)
    if (plan.tenantId !== tenant || plan.chainId !== chainId || plan.assetId !== p.assetId || plan.wallet.toLowerCase() !== p.wallet) throw Error('monitor_plan_binding_mismatch')
    p.market = plan.engine
  }
  const path = process.env.AGENTIC_MONITOR_CONFIG
  const config = path ? Config.parse(JSON.parse(await readFile(path, 'utf8'))) : {}
  const run = await readMonitor(chainId, context, config)
  if (record) await recordMonitor(tenant!, run)
  return run
}
