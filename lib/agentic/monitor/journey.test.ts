import { it, expect, vi } from 'vitest'
import { prepare } from '../journey/prepare'
import { confirm } from '../journey/confirm'
import { explain } from '../journey/explain'
import { fixture, provider, hash, settledClient } from '../../../evals/agentic/journey/fixtures'
import { check, notices, type StoredFinding } from './checks'
import { snapshot } from '../../../evals/agentic/monitor/fixtures'
const finding = (): StoredFinding => ({ ...check(snapshot('market_state', { paused: true, activated: true, changes: [] }))[0], id: 'id', firstSeen: 1, lastSeen: 2, status: 'acknowledged' })
it('preparation refuses active critical findings before any quote or model', async () => {
  const f = fixture(), p = provider(); p.explain = vi.fn(p.explain)
  const result = await prepare(f.input, p, { ...f.options, monitor: async () => [finding()] })
  expect(result).toMatchObject({ ok: false, transactions: [], eligibility: { fixer: 'operator' } })
  expect(p.explain).not.toHaveBeenCalled()
})
it('confirmation reports real settlement alongside newly critical findings, including recovered history', async () => {
  const f = fixture(), result = await prepare(f.input, provider(), f.options); if (!result.ok) throw Error('plan')
  for (const state of ['open', 'acknowledged', 'resolved'] as const) {
    const critical = { ...finding(), status: state, lastCriticalAt: Date.parse(result.plan.createdAt) / 1000 + 1 }
    for (const reverted of [false, true]) {
      const client = settledClient(result.plan), receipt = await client.getTransactionReceipt({ hash })
      client.getTransactionReceipt = vi.fn(async () => ({ ...receipt, status: reverted ? 'reverted' : 'success' })) as typeof client.getTransactionReceipt
      expect(await confirm(result.plan, hash, client, async () => [critical])).toMatchObject({
        ...(reverted ? { ok: false, reason: 'settlement_mismatch' } : { ok: true, event: 'Deposited' }),
        monitoringNotices: [notices.market_state], findingsSincePreparation: [critical],
      })
      expect(client.getTransactionReceipt).toHaveBeenCalledWith({ hash })
    }
  }
})
it('explanation places code-owned notices outside model prose', async () => {
  const f = fixture(), docs = { ...finding(), kind: 'documents' as const, route: ['reviewer' as const], severity: 'warn' as const }
  const result = await explain(f.input.asset, false, provider(), 'understand', async () => [finding(), docs])
  expect(result.monitoringNotices).toMatchInlineSnapshot(`
    [
      "Market state or identity changed — preparation is blocked. Contact: operator.",
      "Documents changed — some facts are being re-reviewed. Contact: reviewer.",
    ]
  `)
})

it('monitoring failure cannot hide a successful settlement', async () => {
  const f = fixture(), result = await prepare(f.input, provider(), f.options); if (!result.ok) throw Error('plan')
  expect(await confirm(result.plan, hash, settledClient(result.plan), async () => { throw Error('monitor unavailable') })).toMatchObject({
    ok: true, event: 'Deposited', findingsSincePreparation: null, monitoringNotices: [expect.stringContaining('Monitoring unavailable')],
  })
})

it('only an appraisal within grace permits withdrawal preparation; deposits and other critical findings stay blocked', async () => {
  const { eligibility } = await import('../journey/eligibility')
  const f = fixture()
  const withdraw = { ...f.input, intent: { kind: 'withdraw' as const, shares: '1', recipient: f.input.wallet, slippageBps: 100 } }
  const stale: StoredFinding = { ...finding(), kind: 'appraisal', reason: 'appraisal_expired', route: ['issuer', 'operator', 'investor_notice'] }
  expect(await eligibility(f.input, { ...f.options, monitor: async () => [stale] })).toMatchObject({ ok: false, reason: notices.appraisal })
  expect(await eligibility(withdraw, { ...f.options, monitor: async () => [stale] })).toMatchObject({ ok: false, reason: notices.appraisal })
  const { marketAdmissions } = await import('../admissions')
  const options = { ...f.options, admissions: [{ ...marketAdmissions[f.input.chainId][0], kind: 'owned_pool' as const }] }
  expect(await eligibility(withdraw, { ...options, monitor: async () => [stale] })).toMatchObject({ ok: true })
  for (const alert of [{ ...stale, reason: 'grace_expired' }, finding()]) {
    expect(await eligibility(withdraw, { ...options, monitor: async () => [alert] })).toMatchObject({ ok: false, reason: notices[alert.kind] })
  }
})
