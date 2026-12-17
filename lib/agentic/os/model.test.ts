import { describe, expect, it } from 'vitest'
import { buildOs, explainProblem, noticeTitle, stepTitle, unfinished } from './model'
import { previewAllowed } from './load'

const NOW = Date.UTC(2026, 11, 17, 15)
const H = 3_600_000
const item = (over: Record<string, unknown>) => ({ kind: 'inbox', item: { id: 'i1', key: 'k', scope: 'base-engine', audience: 'operations', recipient: 'ops', type: 'escalation', title: 'Pool depth falls short by 1.2 quote tokens', evidence: [], createdAt: NOW - 2 * H, updatedAt: NOW - 2 * H, state: 'open', blocking: true, ...over } })
const run = (at: number, runs: Record<string, unknown>[]) => ({ kind: 'supervisor_run', startedAt: at - 60_000, finishedAt: at, runs })
const skill = (at: number, s: string, entry = 'base-engine', status = 'ok') => ({ kind: 'supervisor_skill', skill: s, entry, status, engine: '0xabc', chainId: 84532, finishedAt: at })

describe('Mintware OS model', () => {
  it('puts open blocking problems first, in plain words, and keeps notes separate', () => {
    const d = buildOs([
      item({}),
      item({ id: 'n1', type: 'notice', blocking: false, title: 'No reserve configured for this engine. No action is needed.' }),
      item({ id: 'c1', state: 'cleared', blocking: false, title: 'Monitoring read failed: HTTP request failed.' }),
    ], NOW)
    expect(d.needsYou).toHaveLength(1)
    expect(d.needsYou[0]).toMatchObject({ kind: 'problem', market: 'Base Sepolia market', who: 'Operations', title: 'Pool depth cannot support deployment within the slippage limit.' })
    expect(d.notices.map((n) => n.title)).toEqual(['No reserve is set for this market. Nothing to do.'])
  })

  it('names prepared steps and links them to the existing review page', () => {
    const d = buildOs([item({ id: 'p1', type: 'prepared', audience: 'owner_signer', title: 'idle_above_exit_target', transaction: { to: '0x1' } })], NOW)
    expect(d.needsYou[0].kind).toBe('step')
    expect(d.needsYou[0].title).toMatch(/^Put idle money to work/)
    expect(d.needsYou[0].reviewHref).toMatch(/^\/app\/agentic\/console\/review\/[0-9a-f]+$/)
  })

  it('records a problem opening and clearing in the feed', () => {
    const d = buildOs([item({}), item({ state: 'cleared', blocking: false, updatedAt: NOW - H })], NOW)
    expect(d.feed.map((f) => [f.tone, f.title])).toEqual([['cleared', 'Problem cleared'], ['problem', 'Pool depth cannot support deployment within the slippage limit.']])
    expect(d.needsYou).toHaveLength(0)
  })

  it('counts timed-out checks as unfinished and measures the schedule against every 15 minutes', () => {
    const d = buildOs([
      run(NOW - 30 * H, [{ entry: 'base-engine', skill: 'monitor', status: 'ok' }]),
      run(NOW - 3 * H, [{ entry: 'base-engine', skill: 'monitor', status: 'ok' }, { entry: 'base-engine', skill: 'servicing', status: 'progress', error: 'servicing_timeout' }]),
      skill(NOW - 3 * H, 'monitor'), skill(NOW - 3 * H, 'servicing', 'base-engine', 'progress'),
    ], NOW)
    expect(d.schedule).toMatchObject({ runs24h: 1, expected24h: 96, onTime: false, lastRun: NOW - 3 * H })
    expect(d.schedule.recent).toEqual([{ at: NOW - 3 * H, unfinished: 1 }])
    expect(d.feed[0]).toMatchObject({ tone: 'problem', title: 'Agents ran; 1 check didn’t finish' })
    expect(d.markets).toEqual([expect.objectContaining({ scope: 'base-engine', engine: '0xabc', chainId: 84532, lastCheck: NOW - 3 * H, lastStatus: 'ok' })])
    expect(d.agents.find((a) => a.id === 'monitor')).toMatchObject({ runs24h: 1, problems24h: 0 })
    expect(unfinished({ status: 'ok' })).toBe(false)
  })

  it('writes approvals to the record without exposing who typed what', () => {
    const d = buildOs([
      { kind: 'human_action', action: 'signature', status: 'done', actor: 'did:privy:abc123', entry: 'robinhood-engine', at: NOW - H, verifiedAt: NOW - H + 5000, txHash: '0xfeed' },
      { kind: 'alert_delivery', status: 'delivered', at: NOW - 2 * H, itemId: 'x', alertKind: 'new', attempts: 1, retryable: false },
    ], NOW)
    expect(d.records[0]).toMatchObject({ kind: 'Approval', who: 'An operator', market: 'Robinhood testnet market', proof: '0xfeed' })
    expect(d.records[1]).toMatchObject({ kind: 'Alert', what: 'Sent an alert to the team channel' })
    expect(JSON.stringify(d)).not.toContain('did:privy:abc123')
    expect(d.feed[0]).toMatchObject({ tone: 'person', title: 'A person approved a prepared step' })
  })

  it('never echoes unknown agent text', () => {
    expect(noticeTitle('SECRET rpc https://key@host failed')).toBe('An agent left a note for this market.')
    expect(stepTitle({ title: 'weird_code', key: 'other' })).toBe('A prepared step is ready to review')
  })

  it('only opens the preview on a developer computer with the flag set', () => {
    const dev = { NODE_ENV: 'development', MINTWARE_OS_PREVIEW: 'true' } as unknown as NodeJS.ProcessEnv
    expect(previewAllowed('localhost:3020', dev)).toBe(true)
    expect(previewAllowed('mintware.finance', dev)).toBe(false)
    expect(previewAllowed('localhost:3020', { ...dev, NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(false)
    expect(previewAllowed('localhost:3020', { ...dev, MINTWARE_OS_PREVIEW: undefined } as NodeJS.ProcessEnv)).toBe(false)
    expect(previewAllowed(null, dev)).toBe(false)
  })
})

describe('problem numbers, step expiry and proof links', () => {
  it('reads the numbers from code-owned problem wording only', () => {
    expect(explainProblem('Pool depth falls short by 1.200000 quote tokens within the slippage bound; no deployment meets the minimum action size.').facts)
      .toEqual([['Pool depth short by', '1.2 test dollars'], ['What it stops', 'Moving idle money into the pool']])
    expect(explainProblem('Pool price 0.94 quote tokens differs from approved mark 1.0 by more than the 5% bound; deployment is stopped.').facts)
      .toEqual([['Pool price', '0.94'], ['Approved price', '1'], ['Allowed gap', '5%']])
    expect(explainProblem('monitor stopped: <script>key=abc</script>')).toEqual({ detail: 'An agent stopped partway through. It tries again on its next run.', facts: [] })
    expect(explainProblem('anything else 123').facts).toEqual([])
  })
  it('carries a step’s expiry and links approvals to the right explorer', () => {
    const hash = '0x' + 'a'.repeat(64)
    const d = buildOs([
      item({ id: 'p1', type: 'prepared', audience: 'owner_signer', title: 'idle_above_exit_target', expiresAt: NOW + 20 * 60_000 }),
      skill(NOW - H, 'ops', 'robinhood-engine'), { ...skill(NOW - H, 'ops', 'robinhood-engine'), chainId: 46630 },
      { kind: 'human_action', action: 'signature', status: 'done', entry: 'robinhood-engine', at: NOW, txHash: hash },
    ], NOW)
    expect(d.needsYou[0].expiresAt).toBe(NOW + 20 * 60_000)
    expect(d.records.find((r) => r.kind === 'Approval')?.proofUrl).toBe(`https://explorer.testnet.chain.robinhood.com/tx/${hash}`)
    expect(buildOs([{ kind: 'human_action', action: 'signature', status: 'done', entry: 'x', at: NOW, txHash: hash }], NOW).records[0].proofUrl).toBeUndefined()
  })
})
