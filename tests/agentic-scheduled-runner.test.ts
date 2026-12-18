import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { runnerSummary } from '../scripts/agentic/runner-summary'
import { scheduledRun, unavailable } from '../scripts/agentic/scheduled-runner'

const id = '12345678-1234-4234-8234-123456789abc'
const sensitive = 'private title 0x1234567890123456789012345678901234567890\n::warning::payload'
const run = { id, runs: [{ entry: 'base-engine', status: 'ok', error: sensitive }] }
const item = { scope: 'base-engine', audience: 'operations', type: 'notice', state: 'open',
  title: sensitive, recipient: sensitive, transaction: { payload: sensitive }, evidence: [sensitive] }
const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', SUPABASE_SERVICE_ROLE_KEY: 'test-only', NEXT_PUBLIC_SUPABASE_URL: 'https://example.invalid' }

describe('public runner summary', () => {
  it('counts only open items and prints only known IDs, enums, counts and UUID', () => {
    const line = runnerSummary({ ...run, payload: sensitive, runs: [...run.runs, { entry: sensitive, status: 'error' }] }, {
      inbox: [item, { ...item, audience: 'engineer', type: 'escalation' },
        ...['acknowledged', 'expired', 'cleared'].map(state => ({ ...item, state }))],
      payload: sensitive,
    })
    expect(line).not.toContain(sensitive)
    expect(line).not.toMatch(/0x|title|recipient|payload|transaction|evidence|\n/)
    expect(JSON.parse(line)).toEqual({ runId: id, open: {
      byAudience: { operations: 1, engineer: 1, issuer: 0, org_admin: 0, owner_signer: 0 },
      byType: { ask: 0, escalation: 1, prepared: 0, notice: 1 },
    }, entries: expect.objectContaining({ 'base-engine': 'escalation' }) })
  })

  it.each([
    ['ok', [], 'ok'], ['not_due', [], 'ok'], ['locked', [], 'notice'],
    ['progress', [], 'notice'], ['error', [], 'escalation'],
    ['ok', [item], 'notice'], ['ok', [{ ...item, type: 'prepared' }], 'notice'],
    ['ok', [{ ...item, type: 'ask' }], 'notice'],
  ])('maps %s and open items to %s', (status, inbox, expected) => {
    expect(JSON.parse(runnerSummary({ id, runs: [{ entry: 'base-engine', status }] }, { inbox }))
      .entries['base-engine']).toBe(expected)
  })

  it('rejects arbitrary run IDs and audience/type labels', () => {
    expect(() => runnerSummary({ ...run, id: sensitive }, { inbox: [] })).toThrow()
    for (const field of ['audience', 'type'])
      expect(() => runnerSummary(run, { inbox: [{ ...item, [field]: sensitive }] })).toThrow()
  })
})

describe('scheduled runner boundary', () => {
  it.each([{}, { SUPABASE_SERVICE_ROLE_KEY: 'test-only' }, { NEXT_PUBLIC_SUPABASE_URL: 'https://example.invalid' },
    { ...env, SUPABASE_SERVICE_ROLE_KEY: '  ' }, { ...env, NEXT_PUBLIC_SUPABASE_URL: '' }])(
    'skips all skills and report access if either setting is missing', async missing => {
      const invoke = vi.fn()
      expect(await scheduledRun({ NODE_ENV: 'test', ...missing }, invoke)).toEqual({ line: unavailable, code: 0 })
      expect(invoke).not.toHaveBeenCalled()
    })

  it('exits zero with exactly one line and no stderr from the actual missing-secret CLI', () => {
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/agentic/scheduled-runner.ts'], {
      env: { NODE_ENV: 'test', PATH: process.env.PATH }, encoding: 'utf8',
    })
    expect(child.status).toBe(0)
    expect(child.stdout).toBe(`${unavailable}\n`)
    expect(child.stderr).toBe('')
  })

  it('runs refresh against hosted storage, then formats the hosted projection', async () => {
    const invoke = vi.fn().mockResolvedValueOnce(run).mockResolvedValueOnce({ inbox: [item] })
    const result = await scheduledRun(env, invoke)
    expect(invoke.mock.calls).toEqual([
      [['--once', '--refresh', '--store', 'supabase'], env],
      [['--report', '--store', 'supabase'], env],
    ])
    expect(result).toEqual({ code: 0, line: runnerSummary(run, { inbox: [item] }) })
  })

  it.each(['run', 'report', 'format'])('suppresses sensitive %s failures', async phase => {
    const invoke = vi.fn()
    if (phase !== 'run') invoke.mockResolvedValueOnce(run)
    if (phase === 'format') invoke.mockResolvedValueOnce({ inbox: [{ ...item, type: sensitive }] })
    else invoke.mockRejectedValueOnce(new Error(sensitive))
    expect(await scheduledRun(env, invoke)).toEqual({
      code: 1, line: 'supervisor unavailable: run or hosted report failed',
    })
  })
})

it('keeps the parsed workflow on main with read-only permissions, public testnet RPCs and one secret', () => {
  const workflow = parse(readFileSync('.github/workflows/agentic-supervisor.yml', 'utf8'))
  expect(workflow.on).toEqual({ schedule: [{ cron: '*/15 * * * *' }], workflow_dispatch: null })
  expect(workflow.permissions).toEqual({ contents: 'read' })
  expect(workflow.concurrency).toEqual({ group: 'agentic-supervisor', 'cancel-in-progress': false })
  expect(Object.keys(workflow.jobs)).toEqual(['supervisor'])
  const job = workflow.jobs.supervisor
  expect(job.if).toBe("github.ref == 'refs/heads/main' && github.event.repository.default_branch == 'main' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')")
  expect(job['timeout-minutes']).toBe(10)
  expect(job.permissions).toBeUndefined()
  // Pinned to the v7.0.1 commit SHA (self-audit PLATFORM-05).
  expect(job.steps[0]).toEqual({ uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', with: { ref: 'main', 'persist-credentials': false } })
  expect(job.steps.at(-1).env).toEqual({
    SUPABASE_SERVICE_ROLE_KEY: '${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}',
    NEXT_PUBLIC_SUPABASE_URL: '${{ vars.NEXT_PUBLIC_SUPABASE_URL }}',
    BASE_SEPOLIA_RPC_URL: 'https://base-sepolia-rpc.publicnode.com',
    ROBINHOOD_TESTNET_RPC_URL: 'https://rpc.testnet.chain.robinhood.com',
  })
  expect(job.steps.filter((s: { run?: string }) => s.run).map((s: { run: string }) => s.run)).toEqual([
    'pnpm install --frozen-lockfile', 'node --import tsx scripts/agentic/scheduled-runner.ts',
  ])
  const serialized = JSON.stringify(workflow)
  expect(serialized.match(/secrets\.[A-Z_]+/g)).toEqual(['secrets.SUPABASE_SERVICE_ROLE_KEY'])
  expect(serialized).not.toMatch(/PRIVATE_KEY|PRIVY|pull_request|broadcast|execute-local|upload-artifact/i)
})
