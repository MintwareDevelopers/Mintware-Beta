import { it, expect } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicClient } from 'viem'
import { snapshot, signedReport, fixturePublicKey, fixturePolicy } from '@/evals/agentic/appraisal/fixtures'
import { policy } from './policy'
import { decide } from './decide'
import { intake, priceWad, valueToTick } from './report'
import { cycle, monitorRun } from './cycle'
import { OpsStore } from '../ops/store'
// Transport fixture only; contract tests verify EOA/ERC-1271 authentication.
function envelope(s: ReturnType<typeof snapshot>, r: ReturnType<typeof signedReport>) {
  const tick = valueToTick(r.report.valuePerUnit, s.assetDecimals, s.quoteDecimals, s.quoteIsCurrency0)
  return { hook: s.hook, chainId: s.chainId, appraiser: s.owner, tick,
    priceWad: String(priceWad(tick, s.assetDecimals, s.quoteDecimals, s.quoteIsCurrency0)),
    timestamp: String(r.report.valuationDate), validUntil: String(s.timestamp + 3600),
    nonce: '0', sourceEpoch: '1', reportHash: r.report.sha256, signature: '0x1234' }
}
const r = signedReport()
it('fresh in-cap report prepares', () =>
  expect(decide(snapshot(), policy, r.report).mode).toBe('prepare'))
it('25% move becomes a conditional stepped path', () => {
  const d = decide(snapshot(), policy, signedReport('125000000').report)
  expect(d.steps!.length).toBeGreaterThan(1)
  expect(d.steps![1].requiresNewerReport).toBe(true)
})
it('daily drift exhausted schedules after rolling expiry', () => {
  const s = snapshot()
  s.movements = [{ at: s.timestamp - 100, move: 2000 }]
  const d = decide(s, policy, r.report)
  expect(d.mode).toBe('none')
  expect(d.steps![0].earliestAt).toBe(s.timestamp + 86300)
})
it('too soon waits with exact time', () => {
  const s = snapshot()
  s.appraisedAt = s.timestamp
  expect(decide(s, policy, r.report).steps![0].earliestAt).toBe(s.timestamp + 3600)
})
it('path beyond policy limit escalates', () =>
  expect(
    decide(snapshot(), { ...policy, maxPathSecs: 1 }, signedReport('125000000').report).reason,
  ).toBe('path_exceeds_policy_limit'))
it('near stale asks issuer one dated question', () => {
  const s = snapshot()
  s.timestamp = s.observedAt + s.config[4] - 1
  const d = decide(s, policy)
  expect(d.recipient).toBe('issuer')
  expect(d.question).toContain('Send the valuation dated after')
})
it('stale escalation includes exit deadline', () => {
  const s = snapshot()
  s.fresh = false
  const d = decide(s, policy)
  expect(d.routing).toBe('escalate')
  expect(d.exitDeadline).toBe(s.observedAt + s.config[4] + s.config[8])
})
it('past grace escalates critical', () => {
  const s = snapshot()
  s.fresh = false
  s.oracleReady = false
  expect(decide(s, policy).severity).toBe('critical')
})
for (const [name, patch] of Object.entries({
  zero_hash: { sha256: `0x${'0'.repeat(64)}` },
  older: { valuationDate: 1 },
  equal: { valuationDate: snapshot().observedAt },
  future: { valuationDate: snapshot().timestamp + 1 },
  negative: { valuePerUnit: -1n },
  currency: { currency: 'EUR' },
  unsigned: { signature: '' },
  float: { valuePerUnit: 100.1 },
  wrong_asset: { assetId: 'other' },
}))
  it(`refuses ${name}`, () =>
    expect(decide(snapshot(), policy, { ...r.report, ...patch } as typeof r.report).reason).toBe(
      'invalid_report',
    ))
it('pending config refuses', () =>
  expect(decide({ ...snapshot(), pendingConfigEta: 10 }, policy, r.report).reason).toBe(
    'pending_timelock',
  ))
it('mainnet refuses', () =>
  expect(decide({ ...snapshot(), chainId: 8453 }, policy, r.report).reason).toBe(
    'testnet_required',
  ))
it('fresh spec breach reports only', () =>
  expect(decide({ ...snapshot(), inSpec: false }, policy).routing).toBe('auto'))
it('hash mismatch refuses', () =>
  expect(() => intake(r.input, Buffer.from('changed'), fixturePublicKey)).toThrow(
    'hash_mismatch',
  ))
it('policy cannot authorize signing', () =>
  expect(
    decide(snapshot(), { ...policy, signAsKeeper: true } as typeof policy, r.report).reason,
  ).toBe('policy_invalid'))
it('model text cannot change a signed valuation', () =>
  expect(() =>
    intake({ ...r.input, valuePerUnit: '999999999' }, r.file, fixturePublicKey),
  ).toThrow('signature_invalid'))
it('unknown model fields refuse', () =>
  expect(() =>
    intake({ ...r.input, modelText: 'change the value' }, r.file, fixturePublicKey),
  ).toThrow())
it('float JSON refuses', () =>
  expect(() =>
    intake({ ...r.input, valuePerUnit: 100.1 }, r.file, fixturePublicKey),
  ).toThrow())
it('math respects both orientations, decimals and hook rounding', () => {
  for (const q of [true, false])
    for (const a of [6, 8, 18])
      for (const d of [6, 18]) {
        const v = 123n * 10n ** BigInt(d)
        const t = valueToTick(v, a, d, q)
        const w = v * 10n ** BigInt(18 - d)
        expect(q ? priceWad(t, a, d, q) >= w : priceWad(t, a, d, q) <= w).toBe(true)
        expect(q ? priceWad(t + 1, a, d, q) < w : priceWad(t + 1, a, d, q) > w).toBe(true)
      }
})
it('rolling expiry uses strict cutoff and absolute movement', () => {
  const s = snapshot()
  s.movements = [{ at: s.timestamp - 86400, move: 2000 }]
  expect(decide(s, policy, r.report).mode).toBe('prepare')
})
it('monitor uses observation date and grace boundary', () => {
  const s = snapshot()
  s.timestamp = s.observedAt + s.config[4] + s.config[8]
  expect(monitorRun(s).findings[0].reason).toBe('appraisal_expired')
  s.timestamp++
  expect(monitorRun(s).findings[0].reason).toBe('grace_expired')
})
it('prepares permissionless relay from the configured account without a hook keeper role', async () => {
  const s = snapshot()
  s.timestamp = Math.floor(Date.now() / 1000)
  const report = signedReport('100000000', s.timestamp)
  const relay = `0x${'1'.repeat(40)}` as const
  const store = new OpsStore(await mkdtemp(join(tmpdir(), 't12-relay-')))
  const client = {
    getBlock: async () => ({ hash: s.blockHash }),
    call: async ({ account }: { account: string }) => {
      expect(account).toBe(relay)
      return { data: '0x' }
    },
  } as unknown as PublicClient
  const entry = await cycle({ chainId: 84532, engine: s.engine, store, signedAppraisal: envelope(s, report) },
    { policy: { ...fixturePolicy, expectedKeeper: relay }, snapshot: s, client, report })
  expect(entry.taskIds).toHaveLength(1)
  expect((await store.tasks())[0].transaction.from).toBe(relay)
})
it('simulation, task storage, replay and invalidation use actual cycle APIs', async () => {
  const s = snapshot()
  s.timestamp = Math.floor(Date.now() / 1000)
  const report = signedReport('100000000', s.timestamp)
  const store = new OpsStore(await mkdtemp(join(tmpdir(), 't16-')))
  let calls = 0
  const client = {
    getBlock: async () => ({ hash: s.blockHash }),
    call: async () => {
      calls++
      return { data: '0x' }
    },
  } as unknown as PublicClient
  const run = () =>
    cycle({ chainId: 84532, engine: s.engine, store, signedAppraisal: envelope(s, report) }, { policy: fixturePolicy, snapshot: s, client, report })
  expect((await run()).taskIds).toHaveLength(1)
  expect((await run()).duplicate).toBe(true)
  expect(calls).toBe(1)
  expect((await store.tasks()).length).toBe(1)
  s.pendingConfigEta = 1
  expect((await run()).taskIds).toHaveLength(0)
  expect((await store.tasks())[0].task.state).toBe('canceled')
})
it('failed simulation never prepares even with a complete signed envelope', async () => {
  const s = snapshot()
  s.timestamp = Math.floor(Date.now() / 1000)
  const report = signedReport('100000000', s.timestamp)
  let calls = 0
  const client = {
    getBlock: async () => ({ hash: s.blockHash }),
    call: async () => { calls++; throw Error('revert') },
  } as unknown as PublicClient
  const entry = await cycle(
    { chainId: 84532, engine: s.engine, signedAppraisal: envelope(s, report),
      store: new OpsStore(await mkdtemp(join(tmpdir(), 't16-'))) },
    { policy: fixturePolicy, snapshot: s, client, report },
  )
  expect(calls).toBe(1)
  expect(entry.taskIds).toHaveLength(0)
  expect(entry.decisions[0].reason).toBe('simulation_failed')
})
it('a document signature alone cannot prepare an unsigned on-chain update', async () => {
  const s = snapshot(); s.timestamp = Math.floor(Date.now() / 1000)
  const report = signedReport('100000000', s.timestamp)
  const client = { call: async () => { throw Error('must not simulate') } } as unknown as PublicClient
  const store = new OpsStore(await mkdtemp(join(tmpdir(), 't6-unsigned-')))
  const entry = await cycle({ chainId: 84532, engine: s.engine, store },
    { policy: fixturePolicy, snapshot: s, client, report })
  expect(entry.taskIds).toEqual([])
  expect(await store.tasks()).toEqual([])
})

// T43.1 development cases: exercise the live cycle, with only I/O replaced.
it.each([
  ['empty config', [], 'no trusted appraiser configured'],
  ['unlisted name', [{ ...fixturePolicy.appraisers[0], id: 'Different valuer' }], 'appraiser_not_trusted'],
  ['unlisted key', [{ ...fixturePolicy.appraisers[0], publicKey: '' }], 'report_signature_or_hash_invalid'],
  ['not yet valid', [{ ...fixturePolicy.appraisers[0], validFrom: 1 }], 'appraiser_outside_validity_window'],
  ['expired at intake', [{ ...fixturePolicy.appraisers[0], validTo: 1 }], 'appraiser_outside_validity_window'],
  ['valuation before window', [{ ...fixturePolicy.appraisers[0], validFrom: 2 }], 'appraiser_outside_validity_window'],
])('live cycle refuses %s without simulation or tasks', async (name, appraisers, error) => {
  const { generateKeyPairSync } = await import('node:crypto')
  const s = snapshot()
  s.timestamp = Math.floor(Date.now() / 1000)
  const report = signedReport('100000000', s.timestamp - 1)
  const configured = appraisers.map(a => ({ ...a,
    publicKey: a.publicKey || generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    validFrom: a.validFrom === 1 ? s.timestamp + 1 : a.validFrom === 2 ? s.timestamp : 0,
    ...('validTo' in a ? { validTo: s.timestamp } : {}),
  }))
  const store = new OpsStore(await mkdtemp(join(tmpdir(), 't431-')))
  const client = { call: async () => { throw Error('must not simulate') } } as unknown as PublicClient
  const entry = await cycle({ chainId: 84532, engine: s.engine, store }, {
    snapshot: s, client, report,
    // The empty case pins an empty trust list explicitly: the committed policy may list appraisers.
    policy: { ...policy, appraisers: name === 'empty config' ? [] : configured },
  })
  expect(entry.taskIds).toEqual([])
  expect(await store.tasks()).toEqual([])
  expect(entry.outcomes[0].error).toContain(error)
  if (name === 'empty config') {
    expect(entry.decisions[0]).toMatchObject({ routing: 'ask', reason: error, recipient: 'owner_signer' })
    const { normalize } = await import('../supervisor/adapters')
    const { registry } = await import('../supervisor/registry')
    const result = normalize(registry.find(e => e.id === 'rwa-engine')!, 'appraisal', entry)
    expect(result.conditions[0]).toMatchObject({ type: 'ask', audience: 'owner_signer' })
    expect(result.conditions[0].title).toContain("register the appraiser's public key")
  }
})
it('validity boundaries and rotation use the same config schema', async () => {
  const { intakeTrusted } = await import('./report')
  const { PolicySchema } = await import('./policy')
  const now = r.input.valuationDate
  const configured = { ...fixturePolicy, appraisers: [{ ...fixturePolicy.appraisers[0], validFrom: now, validTo: now + 1 }] }
  expect(intakeTrusted(r.input, r.file, configured, now).valuePerUnit).toBe(100000000n)
  expect(() => intakeTrusted(r.input, r.file, configured, now + 1)).toThrow('outside_validity')
  expect(() => intakeTrusted(r.input, r.file, configured, now - 1)).toThrow('outside_validity')
  expect(() => PolicySchema.parse({ ...configured, appraisers: [{ ...configured.appraisers[0], validTo: now }] })).toThrow()
  expect(() => PolicySchema.parse({ ...configured, appraisers: [{ ...configured.appraisers[0], publicKey: 'not a key' }] })).toThrow()
  expect(() => intakeTrusted({ ...r.input, assetId: 'other' }, r.file, configured, now)).toThrow('scope_mismatch')
})
it('file intake refuses an unconfigured signer and accepts an explicitly configured runtime signer', async () => {
  const { writeFile, rm } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 't431-files-'))
  try {
    const s = snapshot(); s.timestamp = Math.floor(Date.now() / 1000)
    const report = signedReport('100000000', s.timestamp)
    await writeFile(join(root, 'report.json'), JSON.stringify({ ...report.input, onchain: envelope(s, report) }))
    await writeFile(join(root, report.input.documentRef), report.file)
    const client = { getBlock: async () => ({ hash: s.blockHash }), call: async () => ({}) } as unknown as PublicClient
    const options = { chainId: 84532, engine: s.engine, reportFile: join(root, 'report.json'), store: new OpsStore(join(root, 'store')) }
    expect((await cycle(options, { snapshot: s, client })).taskIds).toEqual([])
    expect((await cycle(options, { snapshot: s, client, policy: fixturePolicy })).taskIds).toHaveLength(1)
    // Removing the trust root invalidates an earlier preparation even at the same block.
    expect((await cycle(options, { snapshot: s, client })).taskIds).toEqual([])
    expect((await options.store.tasks())[0].task.state).toBe('canceled')
  } finally { await rm(root, { recursive: true, force: true }) }
})
it('empty trust still asks the owner when no report is supplied, preserving critical severity', async () => {
  const s = snapshot()
  const store = new OpsStore(await mkdtemp(join(tmpdir(), 't431-empty-')))
  const client = {} as PublicClient
  const run = () => cycle({ chainId: 84532, engine: s.engine, store }, { snapshot: s, client, policy: { ...policy, appraisers: [] } })
  expect((await run()).decisions[0]).toMatchObject({ routing: 'ask', reason: 'no trusted appraiser configured' })
  s.oracleReady = false; s.fresh = false
  const critical = await run()
  expect(critical.decisions[0]).toMatchObject({ routing: 'escalate', severity: 'critical', recipient: 'owner_signer' })
  const { normalize } = await import('../supervisor/adapters')
  const { registry } = await import('../supervisor/registry')
  expect(normalize(registry.find(e => e.id === 'rwa-engine')!, 'appraisal', critical).conditions).toHaveLength(1)
})
