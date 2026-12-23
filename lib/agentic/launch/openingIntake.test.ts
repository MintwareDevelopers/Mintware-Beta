import { describe, expect, it, vi } from 'vitest'
import type { IssuerRecord } from '../issuer/model'
import { openingChecklist, openingReason, OPENING_REASONS } from '../issuer/openingChecklist'
import { openingIntake, PrepareBody } from './openingIntake'

const TENANT = '11111111-1111-4111-8111-111111111111'
const TOKEN = { chainId: 84532, address: '0xAbCd000000000000000000000000000000000001', decimals: 18 }
const ISSUER = '0x1234000000000000000000000000000000000009'
const record = (status: IssuerRecord['status'] = 'approved', dossier = true): IssuerRecord => ({
  tenantId: TENANT, assetId: 'northfield', revision: 4, token: TOKEN, status, documents: [], questions: [],
  ...(dossier ? { dossier: { version: 3, status: 'draft' } as IssuerRecord['dossier'] } : {}),
})
const credentials = { accessToken: 'token', wallet: '0x00000000000000000000000000000000000000aa' }
const terms = { name: 'Northfield', symbol: 'nfd', slug: 'Northfield', teamTokens: '5000', priceUsdc: '0.02',
  minFillUsdc: '20', walletCapUsdc: '50', windowDays: '14', lockDays: '90' }
const prepareBody = PrepareBody.parse({ operation: 'prepare', tenantId: TENANT, assetId: 'northfield', issuerWallet: ISSUER, terms, note: 'Term sheet, page 2.' })

describe('the opening checklist after approval', () => {
  it('only appears once the intake is approved', () => {
    expect(openingChecklist(null, null)).toBeNull()
    expect(openingChecklist(record('review'), 'published')).toBeNull()
  })
  it('ticks off from the real records: approval, publishing, then the package', () => {
    const before = openingChecklist(record(), 'draft')!
    expect(before.map(s => [s.key, s.done])).toEqual([['approved', true], ['published', false], ['terms', false], ['approval', false]])
    expect(before[1].detail).toContain('A reviewer who didn’t upload them')
    expect(openingChecklist(record(), 'reviewed')![1].detail).toContain('same reviewer')
    const after = openingChecklist(record(), 'published', 'task-1')!
    expect(after.map(s => s.done)).toEqual([true, true, true, false])
    expect(after[1].detail).toBe('Version 3 is published.')
  })
  it('has plain words for every opening refusal', () => {
    for (const code of ['team_not_issuer_wallet', 'lock_below_minimum', 'dossier_not_published']) expect(OPENING_REASONS[code]).toBeTruthy()
    expect(openingReason('something_new')).toBe('something_new')
  })
})

describe('preparing an opening from an approved issuer', () => {
  it('refuses before approval and never calls prepare', async () => {
    const prepare = vi.fn()
    const r = await openingIntake(credentials, prepareBody, { readIssuer: async () => record('review'), prepare })
    expect(r).toMatchObject({ ok: false, error: 'not_approved', checklist: null })
    expect(prepare).not.toHaveBeenCalled()
  })
  it('check reads the documents’ published status', async () => {
    const r = await openingIntake(credentials, { operation: 'check', tenantId: TENANT, assetId: 'northfield' },
      { readIssuer: async () => record(), readAssetStatus: async () => 'reviewed' })
    expect(r).toMatchObject({ ok: true, assetStatus: 'reviewed' })
    expect(r.checklist![1].done).toBe(false)
  })
  it('builds the package from the intake token, the chain’s USDC and the entered wallet', async () => {
    const prepare = vi.fn().mockResolvedValue({ validation: { ok: true }, task: { id: 'x' } })
    const r = await openingIntake(credentials, prepareBody, { readIssuer: async () => record(), readAssetStatus: async () => 'published',
      prepare, now: () => Date.parse('2026-12-22T00:00:00Z'), newId: () => 'task-1' })
    expect(r).toMatchObject({ ok: true, taskId: 'task-1', reasons: [] })
    const args = prepare.mock.calls[0][0]
    expect(args).toMatchObject({ tenantId: TENANT, taskId: 'task-1', assetId: 'northfield', assetVersion: 3, issuerWallet: ISSUER,
      expiresAt: '2026-12-29T00:00:00.000Z', credentials })
    expect(args.proposal.package).toMatchObject({ engineKind: 'opening', chainId: 84532, symbol: 'NFD', slug: 'northfield', team: ISSUER,
      asset: { address: TOKEN.address.toLowerCase(), decimals: 18 }, quote: { address: '0x036cbd53842c5426634e7929541ec2318f3dcf7e', decimals: 6 },
      windowDays: 14, lockDays: 90, executable: false })
    expect(r.checklist!.map(s => s.done)).toEqual([true, true, true, false])
  })
  it('returns the checks’ refusals and creates nothing', async () => {
    const prepare = vi.fn().mockResolvedValue({ validation: { ok: false, reasons: ['lock_below_minimum', 'team_balance_short'] }, task: null })
    const r = await openingIntake(credentials, prepareBody, { readIssuer: async () => record(), readAssetStatus: async () => 'published', prepare })
    expect(r).toMatchObject({ ok: false, taskId: null, reasons: ['lock_below_minimum', 'team_balance_short'] })
  })
  it('a dossier the operator can’t read is a refusal, not a crash', async () => {
    const prepare = vi.fn().mockRejectedValue(Error('dossier_unavailable'))
    const r = await openingIntake(credentials, prepareBody, { readIssuer: async () => record(), readAssetStatus: async () => null, prepare })
    expect(r).toMatchObject({ ok: false, taskId: null, reasons: ['dossier_unavailable'] })
  })
  it('rejects a form with extra or malformed fields', () => {
    expect(PrepareBody.safeParse({ operation: 'prepare', tenantId: TENANT, assetId: 'northfield', issuerWallet: 'nope', terms, note: 'x' }).success).toBe(false)
    expect(PrepareBody.safeParse({ ...prepareBody, terms: { ...terms, team: ISSUER } }).success).toBe(false)
  })
})
