import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runnerSummary } from '../../../scripts/agentic/runner-summary'
import { registry } from './registry'
import { SupabaseOpsStore } from '../ops/supabase-store'
import { getServiceClient } from '../../web2/supabase'
import { runOnce } from './run'
import { project } from './inbox'
import type { SupervisorStore } from '../ops/journal'

export const RUN_BUDGET_MS = 270000
export const RUN_FAILED = 'supervisor unavailable: run or hosted report failed'
export async function serverlessRun(env: Record<string, string | undefined> = process.env, dependencies: {
  store?: () => SupervisorStore; run?: typeof runOnce; now?: () => number
} = {}) {
  if (env.AGENTIC_RUNNER_ENABLED !== 'true') return {ran: false as const, reason: 'disabled'}
  if (env.AGENTIC_STORE !== 'supabase') return {ran: false as const, reason: 'store_not_supabase'}
  const deadline = (dependencies.now ?? Date.now)() + RUN_BUDGET_MS
  // Each invocation owns disposable skill scratch. Durable journal/checkpoints use the hosted store.
  const root = await mkdtemp(join(tmpdir(), 'mintware-supervisor-'))
  try {
    const store = dependencies.store?.() ?? new SupabaseOpsStore(root, (name, args) =>
      getServiceClient().rpc(name, args).abortSignal(AbortSignal.timeout(5000)))
    let release: () => Promise<void>
    try { release = await store.lock('supervisor-run') }
    catch (error) {
      if (String(error).includes('cycle_locked')) return {ran: false as const, reason: 'locked'}
      throw error
    }
    try {
      const run = await (dependencies.run ?? runOnce)(registry, {runtime: 'serverless', root, deadline}, {store, alerts: {env}})
      return {ran: true as const, line: runnerSummary(run, {inbox: project(await store.entries())})}
    } finally { await release() }
  } finally { await rm(root, {recursive: true, force: true}) }
}
