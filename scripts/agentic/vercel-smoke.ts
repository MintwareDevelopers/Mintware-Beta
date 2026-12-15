/**
 * Vercel-style smoke test of the daily agent run (CI, no secrets).
 *
 * Runs the same serverless path as /api/cron/agentic-supervisor with VERCEL=1, against live testnets,
 * read-only, with a throwaway local journal. Fails on errors that mean the code is broken in Vercel's
 * environment; transient network/time-budget classes are reported but do not fail the check.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.VERCEL = '1'
delete process.env.AGENTIC_MONITOR_TENANT_ID

const transient = new Set([
  'servicing_timeout', 'skill_timeout', 'appraisal_read_timeout', 'weekly_measures_timeout',
  'rpc_all_endpoints_failed', 'rpc_timeout', 'rpc_unavailable', 'rpc_http_error', 'rpc_aborted',
])

const { registry } = await import('../../lib/agentic/supervisor/registry')
const { runOnce } = await import('../../lib/agentic/supervisor/run')
const { OpsStore } = await import('../../lib/agentic/ops/store')

const root = await mkdtemp(join(tmpdir(), 'mintware-vercel-smoke-'))
let failed = 0
try {
  const store = new OpsStore(join(root, 'journal'), { scratch: true })
  const run = await runOnce(registry, { runtime: 'serverless', root, deadline: Date.now() + 270000 }, { store, alerts: { env: {} } })
  for (const r of run.runs as Array<{ entry: string; skill: string; status?: string; error?: string }>) {
    const error = r.error ?? ''
    const bad = error !== '' && !transient.has(error)
    if (bad) failed++
    console.log(`${bad ? 'FAIL' : error ? 'warn' : 'ok  '} ${r.entry} ${r.skill} ${r.status ?? ''} ${error}`.trimEnd())
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
if (failed) {
  console.error(`${failed} skill(s) failed in a Vercel-style run`)
  process.exit(1)
}
console.log('Vercel-style agent run: no code errors')
