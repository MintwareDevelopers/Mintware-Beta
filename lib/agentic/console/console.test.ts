import { afterEach, expect, it, vi } from 'vitest'
import publicSources from './public-sources.json'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { renderToStaticMarkup } from 'react-dom/server'
import { isT10Report, inboxDecisions, factDecisions, marketCards, sortDecisions, type ConsoleData, type ReviewQueue } from './model'
import { loadConsole } from './load'
import { ConsoleView } from '@/app/app/agentic/console/view'
// Synthetic catalog; no private documents, source captures or local journals.
const state = vi.hoisted(() => ({ catalog: true }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs,
    readFile: async (path: any, ...args: any[]) => {
      const name = String(path)
      if (name === 'docs/agentic/console-onboarding.json' && state.catalog) {
        const fingerprint = 'a'.repeat(64)
        return JSON.stringify([{ intake: { assetId: 'paxg', chainId: 84532, tokenAddresses: [], documents: [] },
          package: { version: 'onboarding-v1', assetId: 'paxg', chainId: 84532, intakeFingerprint: fingerprint,
            packageFingerprint: fingerprint, evidenceFingerprint: fingerprint, fixture: true,
            profile: { facts: [], policyFacts: [], notices: [] }, template: 'A_open_oracle', templateReasons: [],
            routing: [], questions: [], operationsTasks: [], escalations: [], status: 'ready_for_signoff', executable: false,
            monitoring: { approvalRequired: true, live: false, checks: [], policies: [{ path: 'config/agentic/roles.json', contentHash: fingerprint, action: 'approve engine-specific policy' }] } } }])
      }
      if (name.startsWith('docs/agentic/') || name.startsWith('tmp/')) throw Object.assign(Error('Absent in public export'), { code: 'ENOENT' })
      return (fs.readFile as any)(path, ...args)
    },
    readdir: async (path: any, ...args: any[]) => {
      if (String(path).startsWith('tmp/') || String(path).startsWith('docs/agentic/')) throw Object.assign(Error('Absent in public export'), { code: 'ENOENT' })
      return (fs.readdir as any)(path, ...args)
    },
  }
})
vi.mock('../facts/repository', () => ({ createFactRepository: () => ({ queue: async () => { throw Error('No local session') } }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }))
afterEach(() => { state.catalog = true; vi.unstubAllGlobals() })
const empty: ConsoleData = { decisions: [], markets: [], pipeline: [], evidence: [], notices: [] }
it('renders all three empty areas without inferred totals and keeps later areas explicit', () => {
  for (const area of ['inbox', 'markets', 'pipeline', 'governance', 'roster', 'scorecard', 'golive']) {
    const html = renderToStaticMarkup(ConsoleView({ data: empty, area }))
    expect(html).not.toContain('Coming in T38b')
    expect(html).not.toContain('Approve fact')
    expect(html).not.toContain('0.00')
    expect(html).not.toContain('bg-black')
    for (const [, target] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${target}"`)
  }
})
it('expires prepared items, retains acknowledged blockers and sorts urgent items first', () => {
  const base = { id: 'x', scope: 'base-engine', key: 'band', title: 'Outside band', audience: 'operations', recipient: 'operator', state: 'acknowledged', blocking: true, createdAt: 1, updatedAt: 1, evidence: [] }
  const rows = inboxDecisions([{ kind: 'inbox', item: { ...base, type: 'escalation' } }, { kind: 'inbox', item: { ...base, id: 'old', type: 'prepared', expiresAt: 10 } }], 10)
  expect(rows.map(r => r.id)).toEqual(['inbox-x'])
  expect(sortDecisions([{ ...rows[0], id: 'routine', urgency: 'Routine' }, ...rows])[0].urgency).toBe('Urgent')
})
it('offers only validator-approved simple decisions and removes them on stale or blocked evidence', () => {
  const fingerprint = `0x${'a'.repeat(64)}`
  const q = { queue: [{ fingerprint, field: 'claim', runA: [{ sentence: 'Agent proposal' }], runB: [], explanation: 'Review' }], simpleActions: { [fingerprint]: ['approve', 'reject'] } } as unknown as ReviewQueue
  expect(factDecisions(q)[0].factFingerprint).toBe(fingerprint)
  for (const variation of [{ documentsStale: true }, { identityBlocked: true }, { simpleActions: {} }]) {
    expect(factDecisions({ ...q, ...variation })[0].factFingerprint).toBeUndefined()
  }
  expect(factDecisions({ ...q, queue: q.queue.map(r => ({ ...r, superseded: true })) })).toEqual([])
})
it('reads public and synthetic fixtures without network; displayed sources resolve within the public allowlist', async () => {
  vi.stubGlobal('fetch', () => { throw Error('Network forbidden') })
  const data = await loadConsole('127.0.0.1:3010')
  expect(data.markets.length).toBeGreaterThanOrEqual(3)
  expect(data.pipeline.some(p => p.id === 'paxg')).toBe(true)
  expect(data.decisions.some(d => d.kind === 'Policy change')).toBe(true)
  expect(data.notices.some(n => n.includes('Local fact queue unavailable'))).toBe(true)
  for (const entry of data.evidence.filter(e => e.sourcePath)) {
    expect(Object.values(publicSources)).toContain(entry.sourcePath)
    await expect(readFile(entry.sourcePath!, 'utf8')).resolves.toBeTruthy()
  }
  for (const area of ['inbox', 'markets', 'pipeline', 'roster', 'scorecard', 'governance', 'golive']) {
    const html = renderToStaticMarkup(ConsoleView({ data, area }))
    for (const [, target] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${target}"`)
    expect(html).not.toContain('Approve fact')
    expect(html).not.toContain('Sign transaction')
    expect(html).not.toMatch(/docs\/agentic\/(?:tickets|audit|PLAN|console-onboarding)/)
  }
}, 30000)
it('keeps unavailable fees, lending and feed age unknown in existing capital evidence', async () => {
  const { snapshot } = JSON.parse(await readFile('evals/agentic/capital/first-view.json', 'utf8'))
  const card = marketCards(snapshot).find(m => m.id === 'base-engine')!
  expect(card.readings.find(r => r.label === 'Lent / yield by venue')?.text).toContain('missing')
  expect(card.readings.find(r => r.label === 'Feed age')?.text).toContain('missing')
  expect(card.readings.find(r => r.label === 'Fees harvested')?.text).not.toMatch(/^0/)
})
it('existing approval SQL refuses an agent approving its own issuer proposal even with reviewer grant', async () => {
  const db = new PGlite()
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE public.orgs(id uuid PRIMARY KEY,owner_wallet text); CREATE TABLE public.org_members(org_id uuid,wallet text,status text);')
    for (const file of ['20261209211232_agentic_asset_storage.sql', '20261210131632_agentic_tasks_approvals.sql']) await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'))
    const tenant = '00000000-0000-4000-8000-000000000001', task = '00000000-0000-4000-8000-000000000002', agent = `0x${'a'.repeat(40)}`, human = `0x${'b'.repeat(40)}`
    await db.query('INSERT INTO public.orgs VALUES ($1,$2)', [tenant, agent])
    await db.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2),($1,$3)', [tenant, agent, human])
    await db.exec('SET ROLE service_role')
    await db.query('SELECT public.agentic_asset_access($1,$2,$3,1,$4,$5)', ['create', tenant, 'paxg', agent, { tenantId: tenant, assetId: 'paxg', version: 1, status: 'draft', token: { chainId: 84532 }, review: null, evidence: [{ review: null }] }])
    const plan = { action: 'prepare_issuer_package', assetId: 'paxg', assetVersion: 1, chainId: 84532, inputDigest: 'a'.repeat(64), templateVersion: 'fixture-v1', policyVersion: 'preparation-v1', expiresAt: new Date(Date.now() + 600000).toISOString(), executable: false }
    const rpc = (actor: string, payload: unknown) => db.query<{ v: { plan_digest: string } }>('SELECT public.agentic_task_user($1,$2,$3,$4) AS v', [tenant, task, actor, payload])
    const created = await rpc(agent, { operation: 'create', expectedRevision: 0, plan })
    const approval = { operation: 'approve', expectedRevision: 1, planDigest: created.rows[0].v.plan_digest, expiresAt: new Date(Date.now() + 300000).toISOString() }
    await expect(rpc(agent, approval)).rejects.toThrow()
    await expect(rpc(human, { ...approval, planDigest: 'f'.repeat(64) })).rejects.toThrow()
    await expect(rpc(human, approval)).resolves.toBeDefined()
    await expect(rpc(human, approval)).rejects.toThrow()
  } finally { await db.close() }
}, 30000)

it('does not call another demo or an incomplete success a stopped T10 market', () => {
  expect(isT10Report({ localOnly: true, status: 'passed', label: 'T13' })).toBe(false)
  expect(isT10Report({ localOnly: true, forkBlock: 68622085, modelCostMicrousd: 0, status: 'passed' })).toBe(false)
  expect(isT10Report({ localOnly: true, forkBlock: 68622085, modelCostMicrousd: 0, status: 'failed' })).toBe(true)
})

it('renders a development correction candidate and pending governance proposal with evidence links', async () => {
  const { roster, governanceQueue } = await import('./operations')
  const now = Date.parse('2026-12-13T12:00:00Z')
  const candidate = { kind: 'eval_candidate' as const, id: 'a'.repeat(64), suite: 'facts' as const, agent: 'intake' as const, reviewer: 'human', createdAt: '2026-12-13T11:00:00Z', input: 'Dev question: is custody itself a redemption guarantee?', agentOutput: 'Guaranteed redemption', correction: 'Reject: custody does not establish a guarantee.' }
  const events = [{ kind: 'inbox', item: { id: 'pending', type: 'prepared', state: 'open', key: 'pending-keeper', scope: 'fixture', title: `Keeper pending, ETA ${now / 1000 + 120}`, createdAt: now, updatedAt: now, transaction: { safe: 'fixture Safe', nonce: '7', simulation: 'recorded fixture only' } } }]
  const data: ConsoleData = { ...empty, corrections: [candidate], roster: roster([], [candidate], now), governance: governanceQueue(events, now), evidence: [{ id: `candidate-${candidate.id}`, label: 'Dev correction', value: candidate }, { id: 'governance', label: 'Dev governance', value: events }] }
  const html = renderToStaticMarkup(ConsoleView({ data, area: 'roster' }))
  expect(html).toContain('custody does not establish a guarantee')
  expect(html).toContain('Nothing here changes an eval set')
  const governance = renderToStaticMarkup(ConsoleView({ data, area: 'governance' }))
  expect(governance).toContain('2 minutes remaining')
  expect(governance).toContain('fixture Safe')
  for (const rendered of [html, governance]) for (const [, target] of rendered.matchAll(/href="#([^"]+)"/g)) expect(rendered).toContain(`id="${target}"`)
})

it('keeps absent private onboarding records explicit without fabricating a stage or policy decision', async () => {
  state.catalog = false
  const data = await loadConsole('127.0.0.1:3010')
  expect(data.pipeline).toEqual([])
  expect(data.decisions.filter(d => d.kind === 'Policy change')).toEqual([])
  expect(data.notices).toContain('Saved onboarding catalog missing or invalid; fixture stages unavailable.')
  expect(data.roles).toBeDefined()
  expect(data.evidence.some(e => e.id === 'roles')).toBe(true)
  expect(data.evidence.some(e => e.id === 'drill')).toBe(false)
})
