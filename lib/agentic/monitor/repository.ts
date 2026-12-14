import { createServerClient } from '@supabase/ssr'
import { z } from 'zod'
import { authenticateAssetActor } from '../access'
import { impacts, type StoredFinding } from './checks'
import type { MonitorContext, readMonitor } from './read'

/** All monitor database operations are local-only, including cron. Redirects cannot carry the key remotely. */
export async function monitorRpc(name: 'agentic_monitor_access' | 'agentic_monitor_worker', args: Record<string, unknown>) {
  const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password) throw Error('local_monitor_database_required')
  const client = createServerClient(url.href, process.env.SUPABASE_SERVICE_ROLE_KEY!, { cookies: { getAll: () => [], setAll: () => {} }, global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) } })
  const { data, error } = await client.rpc(name, args)
  if (error || data === null) throw Error('Monitor operation unavailable')
  return data
}
export type MonitorView = { findings: StoredFinding[]; runs: { chainId: number; blockNumber: string; observedAt: number; errors: { check: string; reason: string }[] }[] }
export async function monitorAccess(credentials: { accessToken: string; wallet: string }, tenant: string, id?: string, note?: string): Promise<MonitorView> {
  const actor = await authenticateAssetActor(credentials.accessToken, credentials.wallet)
  return monitorRpc('agentic_monitor_access', { p_tenant: z.string().uuid().parse(tenant), p_actor: actor, p_id: id ? z.string().uuid().parse(id) : null, p_note: note ?? null })
}
export const monitorContext = async (tenant: string, chainId: number): Promise<MonitorContext> => monitorRpc('agentic_monitor_worker', { p_tenant: z.string().uuid().parse(tenant), p_chain: chainId })
export const recordMonitor = (tenant: string, run: Awaited<ReturnType<typeof readMonitor>>) => monitorRpc('agentic_monitor_worker', { p_tenant: z.string().uuid().parse(tenant), p_chain: run.chainId, p_run: run })
export async function readImpact(scope: { tenantId: string; chainId: number; assetId: string; engine?: string; wallet?: string }, since?: number) {
  if (process.env.AGENTIC_MONITOR_ENABLED !== 'true') return []
  return impacts((await monitorContext(scope.tenantId, scope.chainId)).findings, scope, since)
}
