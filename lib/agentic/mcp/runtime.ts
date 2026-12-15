import { agentRpcTransport } from '../rpc'
import pg from 'pg'
import { createPublicClient } from 'viem'
import { readAdmittedMarkets } from '../markets'
import { impacts, type StoredFinding } from '../monitor/checks'
import type { ReadOptions } from '../journey/eligibility'
import type { JourneyClient } from '../journey/client'
import { chainsFor, localDatabase, type Bundle } from './bundle'

export type Runtime = {
  weekly?(week: string): Promise<import('../supervisor/weekly').WeeklyReport>
  servicing?(entry: string, options: {fromBlock?: bigint; throughBlock?: bigint; wallet?: `0x${string}`}): Promise<import('../servicing/report').Report>
  capital?(wallet: string, chainId?: number): Promise<ReturnType<typeof import('../capital/facts').capitalView>>
  options(chainId: number): Promise<ReadOptions & { client: JourneyClient }>
  findings(tenantId: string, chainId: number): Promise<StoredFinding[]>
  close(): Promise<void>
}
export function createRuntime(bundle: Bundle): Runtime {
  const chains = chainsFor(bundle)
  const admissions = Object.fromEntries(bundle.chains.map(c => [c.chainId, bundle.admissions.filter(a => a.chainId === c.chainId)]))
  const pool = bundle.monitorDatabaseUrl ? new pg.Pool({ ...localDatabase(bundle.monitorDatabaseUrl), max: 2,
    connectionTimeoutMillis: 3000, statement_timeout: 5000, options: '-c default_transaction_read_only=on' }) : null
  const findings: Runtime['findings'] = async (tenant, chainId) => {
    if (!pool) throw Error('monitoring_unavailable')
    // SELECT only; never call the monitor worker's write-capable function.
    const result = await pool.query('SELECT public.agentic_monitor_rows($1) AS findings, EXISTS(SELECT 1 FROM public.agentic_monitor_runs WHERE tenant_id=$1 AND chain_id=$2) AS observed', [tenant, chainId])
    if (!result.rows[0].observed) throw Error('monitoring_unavailable')
    return (result.rows[0].findings as StoredFinding[]).filter(f => f.chainId === chainId)
  }
  return { findings, close: async () => { await pool?.end() }, options: async chainId => {
    const chain = chains[chainId]
    if (!chain) throw Error('unsupported_chain')
    const client = createPublicClient({ transport: agentRpcTransport(chain, { env: {}, primary: chain.rpcUrl }), cacheTime: 0 })
    // Historical local forks use their own clock; public testnets always use wall time.
    const started = Date.now()
    const stamp = chain.kind === 'local-fork' ? Number((await client.getBlock()).timestamp) * 1000 : Date.now()
    return { client, now: () => stamp + Date.now() - started, admissions: admissions[chainId],
      markets: id => readAdmittedMarkets(id, { client, chains, admissions, env: {} }),
      monitor: async (scope, since) => impacts(await findings(scope.tenantId, scope.chainId), scope, since) }
  } }
}
