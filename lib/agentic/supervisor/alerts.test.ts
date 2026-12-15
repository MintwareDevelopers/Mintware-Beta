import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpsStore } from '../ops/store'
import { acknowledge, reconcile, project, type Condition } from './inbox'
import { deliverAlerts, alertWebhook } from './alerts'
import { ALERT_CONSOLE, alertText, consoleAlerts, deliveries } from './alert-model'
import { registry } from './registry'
import { runOnce } from './run'
import { serverlessRun } from './serverless'

const env = {AGENTIC_ALERTS_ENABLED: 'true', AGENTIC_ALERT_WEBHOOK_URL: 'https://hooks.slack.com/services/TEST/ONLY/fake-token'}
const condition: Condition = {key: 'test', title: 'Test escalation: please verify alert delivery.', type: 'escalation', audience: 'engineer', recipient: 'private-recipient', evidence: ['private-payload']}
const roots: string[] = []
const fetchMock = () => vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {status: 200}))
async function journal() { const root = await mkdtemp(join(tmpdir(), 't53-')); roots.push(root); return new OpsStore(root) }
async function open(store: OpsStore, key = 'test', at = 1) { await reconcile(store, 'base-engine:ops', [{...condition, key}], at) }
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, {recursive: true, force: true}) })

it('delivers exactly one new and one cleared notice across fresh store instances; acknowledgment is not clearing', async () => {
  const store = await journal(), send = fetchMock()
  await open(store)
  await deliverAlerts(store, registry, {env, fetch: send})
  const id = project(await store.entries())[0].id
  await acknowledge(store, id, 2)
  await deliverAlerts(new OpsStore(store.root), registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(1)
  await reconcile(store, 'base-engine:ops', [], 3)
  await deliverAlerts(new OpsStore(store.root), registry, {env, fetch: send})
  await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(2)
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).text).toContain('New escalation')
  expect(JSON.parse(String(send.mock.calls[1][1]?.body)).text).toContain('Escalation cleared')
  expect([...deliveries(await store.entries()).values()]).toMatchObject([
    {itemId: id, alertKind: 'new', status: 'delivered', attempts: 1},
    {itemId: id, alertKind: 'cleared', status: 'delivered', attempts: 1},
  ])
  // The dedupe identity is the inbox id, including after a later recurrence.
  await open(store, 'test', 4)
  await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(2)
})
it.each([
  {}, {...env, AGENTIC_ALERTS_ENABLED: 'TRUE'}, {...env, AGENTIC_ALERTS_ENABLED: 'false'},
  ...['http://hooks.slack.com/services/a/b/c', 'https://hooks.slack.com.evil.test/services/a/b/c',
    'https://user:pass@hooks.slack.com/services/a/b/c', 'https://hooks.slack.com:8443/services/a/b/c',
    'https://discord.com/api/webhooks/123/token', 'https://hooks.slack.com/services/a/b/c?secret=x',
    'https://127.0.0.1/services/a/b/c', 'invalid'].map(AGENTIC_ALERT_WEBHOOK_URL => ({...env, AGENTIC_ALERT_WEBHOOK_URL})),
])('disabled or invalid configuration never opens the store or calls the network: %j', async input => {
  const store = await journal(), send = fetchMock(), lock = vi.spyOn(store, 'lock')
  await deliverAlerts(store, registry, {env: input, fetch: send})
  expect(send).not.toHaveBeenCalled(); expect(lock).not.toHaveBeenCalled()
})
it.each(['discord.com', 'discordapp.com'])('accepts %s Slack-compatible endpoints', host => {
  expect(alertWebhook({...env, AGENTIC_ALERT_WEBHOOK_URL: `https://${host}/api/webhooks/123/fake/slack`})).toBeDefined()
})
it('retries rejected requests next run, at most three attempts, without retaining response details', async () => {
  const store = await journal(), send = vi.fn<typeof fetch>().mockImplementation(async () => new Response('private error and token', {status: 503}))
  await open(store)
  await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(1)
  expect(consoleAlerts(await store.entries())[0].delivery).toContain('retry next run')
  await deliverAlerts(store, registry, {env, fetch: send})
  await deliverAlerts(store, registry, {env, fetch: send})
  await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(3)
  expect(consoleAlerts(await store.entries())[0].delivery).toContain('retry limit reached')
  expect(JSON.stringify(await store.entries())).not.toContain('private error')
})
it('can recover from rejection and does not repeat successful delivery', async () => {
  const store = await journal(), send = fetchMock().mockResolvedValueOnce(new Response(null, {status: 429}))
  await open(store)
  for (let i = 0; i < 3; i++) await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(2)
  expect(consoleAlerts(await store.entries())[0].delivery).toBe('Delivered')
})
it('limits batches to ten and annotates overflow without dropping later alerts', async () => {
  const store = await journal(), send = fetchMock()
  await reconcile(store, 'base-engine:ops', Array.from({length: 13}, (_, i) => ({...condition, key: `item-${i}`})), 1)
  await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(10)
  expect(JSON.parse(String(send.mock.calls[9][1]?.body)).text).toContain('+3 more')
  await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).toHaveBeenCalledTimes(13)
})
it('serializes simultaneous dispatchers and records intent before any network call', async () => {
  const store = await journal()
  await open(store)
  let finish!: () => void, started!: () => void
  const ready = new Promise<void>(r => {started = r}), wait = new Promise<void>(r => {finish = r})
  const send = vi.fn<typeof fetch>(async () => {
    expect([...deliveries(await store.entries()).values()][0]).toMatchObject({status: 'failed', reason: 'unconfirmed', retryable: false})
    started(); await wait; return new Response(null, {status: 200})
  })
  const first = deliverAlerts(store, registry, {env, fetch: send})
  await ready
  await deliverAlerts(new OpsStore(store.root), registry, {env, fetch: send})
  finish(); await first
  expect(send).toHaveBeenCalledTimes(1)
})
it('does not resend ambiguous timeouts or a successful send whose journal confirmation failed', async () => {
  for (const failJournal of [false, true]) {
    const store = await journal(), send = failJournal ? fetchMock() : vi.fn<typeof fetch>().mockRejectedValue(Error(env.AGENTIC_ALERT_WEBHOOK_URL))
    await open(store)
    const append = store.append.bind(store)
    vi.spyOn(store, 'append').mockImplementation(async event => {
      if (failJournal && (event as {status?: string}).status === 'delivered') throw Error('journal unavailable')
      await append(event)
    })
    if (failJournal) await expect(deliverAlerts(store, registry, {env, fetch: send})).rejects.toThrow('alert_delivery_unavailable')
    else await deliverAlerts(store, registry, {env, fetch: send})
    await deliverAlerts(new OpsStore(store.root), registry, {env, fetch: send})
    expect(send).toHaveBeenCalledTimes(1)
    expect(consoleAlerts(await store.entries())[0].delivery).toContain('unconfirmed')
    expect(JSON.stringify(await store.entries())).not.toContain(env.AGENTIC_ALERT_WEBHOOK_URL)
  }
})
it('never leaks arbitrary titles, wallet addresses, payloads or webhook URLs, and refuses redirects', async () => {
  const store = await journal(), send = fetchMock(), wallet = `0x${'a'.repeat(40)}`
  await reconcile(store, 'base-engine:ops', [{...condition, title: `ops stopped: ${wallet} ${env.AGENTIC_ALERT_WEBHOOK_URL} secret=banana`, transaction: {secret: 'payload'}}], 1)
  await deliverAlerts(store, registry, {env, fetch: send})
  const body = String(send.mock.calls[0][1]?.body)
  for (const value of [wallet, env.AGENTIC_ALERT_WEBHOOK_URL, 'banana', 'payload', 'private-recipient']) expect(body).not.toContain(value)
  expect(body).toContain('ops stopped'); expect(body).toContain('Engine: base-engine'); expect(body).toContain(ALERT_CONSOLE)
  expect(send.mock.calls[0][1]).toMatchObject({redirect: 'error', method: 'POST'})
  const item = project(await store.entries())[0]
  expect(alertText({...item, title: 'a secret with ordinary words'}, 'new', wallet)).not.toContain('ordinary words')
  expect(alertText(item, 'new', wallet)).not.toContain(wallet)
})
it('does not send stale never-announced clears, notices, or unknown registry scopes', async () => {
  const store = await journal(), send = fetchMock()
  await open(store); await reconcile(store, 'base-engine:ops', [], 2)
  await reconcile(store, 'unknown:ops', [condition], 3)
  await reconcile(store, 'base-engine:ops', [{...condition, key: 'notice', type: 'notice'}], 4)
  await deliverAlerts(store, registry, {env, fetch: send})
  expect(send).not.toHaveBeenCalled()
})
it.each(['cli', 'serverless'] as const)('dispatches at the end of a real %s supervisor pass with only fixture I/O', async runtime => {
  const store = await journal(), send = fetchMock()
  const entry = {...registry[0], skills: [{name: 'monitor' as const, cadenceSecs: 60}]}
  const runner = vi.fn(async () => ({conditions: [condition], complete: true, decisions: 1, automatic: 0, evidence: {}}))
  if (runtime === 'cli') {
    await runOnce([entry], {}, {store, runner, weeklyBudgetMs: 1, alerts: {env, fetch: send}})
  } else {
    vi.stubGlobal('fetch', send)
    await serverlessRun({...env, AGENTIC_RUNNER_ENABLED: 'true', AGENTIC_STORE: 'supabase'}, {
      store: () => store, run: (_entries, options, deps) => runOnce([entry], options, {...deps, runner, weeklyBudgetMs: 1}),
    })
  }
  expect(send).toHaveBeenCalledTimes(1)
  expect((await store.entries()).some(e => e.kind === 'supervisor_run')).toBe(true)
})
it('defers delivery when the run has no remaining budget', async () => {
  const store = await journal(), send = fetchMock()
  await open(store)
  await deliverAlerts(store, registry, {env, fetch: send, now: () => 100, deadline: 100})
  expect(send).not.toHaveBeenCalled()
  expect(deliveries(await store.entries()).size).toBe(0)
})
