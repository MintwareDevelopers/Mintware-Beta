import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { validateLaunch } from './validate'
import { openingAmounts, openingSummary, openingTerms } from './opening'
import { reviewLaunch } from './review'
import { dossierDigest, digest } from './artifact'
import { now } from '../../../evals/agentic/launch/fixtures'
import { issuerWallet, openingDossier, openingFacts, openingPackage, openingRationale } from '../../../evals/agentic/launch/opening'
import type { TaskSnapshot } from '../tasks'

vi.mock('../taskRepository', () => ({ createTaskRepository: vi.fn() }))
vi.mock('../assetRepository', () => ({ createAssetRepository: vi.fn() }))

describe('opening launch package', () => {
  it('passes with the issuer wallet as team and returns the launcher terms', () => {
    const r = validateLaunch(openingPackage, openingDossier, openingFacts, now)
    expect(r.reasons).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.env).toEqual({ slug: 'rehearsal-co', name: 'Rehearsal Co', symbol: 'RHC', example: false,
      token: '0x2222222222222222222222222222222222222222', team: issuerWallet, teamTokens: '5000', priceUsdc: '0.02',
      minFillUsdc: '25', walletCapUsdc: '40', windowDays: 7, lockDays: 90 })
  })

  it('computes the cap as the contract does: tokens × price', () => {
    const a = openingAmounts(openingPackage)!
    expect(a.cap).toBe(100_000_000n)
    expect(openingSummary(openingPackage)[0]).toContain('about $100 can pair')
  })

  it('terms carry every field the launcher reads', () => {
    const launcher = readFileSync('scripts/ops/launch-market-opening.mjs', 'utf8')
    for (const key of Object.keys(openingTerms(openingPackage))) expect(launcher).toContain(`T.${key}`)
  })

  it('refuses stale facts and a wallet cap above what can pair', () => {
    const r = validateLaunch({ ...openingPackage, walletCapUsdc: '500' }, openingDossier, { ...openingFacts, timestamp: now - 120 }, now)
    expect(r.ok).toBe(false)
    expect(r.reasons).toEqual(expect.arrayContaining(['wallet_limit_invalid', 'facts_chain_or_freshness_invalid']))
  })

  it('review reads facts with the issuer wallet bound in the stored package', async () => {
    const scope = { tenantId: openingDossier.tenantId, taskId: '00000000-0000-4000-8000-000000000003' }
    const artifact = { tenantId: openingDossier.tenantId, assetId: openingDossier.assetId, assetVersion: 1,
      dossierDigest: dossierDigest(openingDossier), proposal: { package: openingPackage, rationale: openingRationale }, issuerWallet }
    const task = { tenant_id: scope.tenantId, task_id: scope.taskId, principal: 'issuer', state: 'awaiting_approval', revision: 1, plan_version: 1,
      fence: 0, lease_until: null, worker_id: null, attempt_id: null, approvals: [], events: [], result: null, plan_digest: 'a'.repeat(64),
      plan: { action: 'prepare_issuer_package', assetId: openingDossier.assetId, assetVersion: 1, chainId: 84532, inputDigest: digest(artifact),
        templateVersion: 'launch-v1', policyVersion: 'preparation-v1', expiresAt: '2026-12-10T15:00:00Z', executable: false } } as unknown as TaskSnapshot
    const facts = vi.fn().mockResolvedValue(openingFacts)
    vi.useFakeTimers(); vi.setSystemTime(now * 1000)
    try {
      const r = await reviewLaunch({ accessToken: 't', wallet: 'reviewer' }, scope, undefined, {
        tasks: { read: vi.fn().mockResolvedValue(task), mutate: vi.fn() } as never,
        assets: { read: vi.fn().mockResolvedValue(openingDossier) } as never,
        artifact: vi.fn().mockResolvedValue(artifact) as never, facts })
      expect(facts).toHaveBeenCalledWith(84532, openingPackage, { issuerWallet })
      expect(r.validation.ok).toBe(true)
    } finally { vi.useRealTimers() }
  })
})
