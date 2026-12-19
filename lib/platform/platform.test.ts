import { describe, expect, it } from 'vitest'
import { PRODUCT_KINDS } from './kinds'
import { PLATFORM, instanceName } from './map'
import { OPENING_TITLES, REFUND_GRACE_SECS, openingDeadlines, type OpeningClock } from './deadlines'
import { EntrySchema, registry } from '@/lib/agentic/supervisor/registry'
import { alertMarket, alertTitle } from '@/lib/agentic/supervisor/alert-model'
import { explainProblem, noticeTitle } from '@/lib/agentic/os/model'

const DAY = 86_400
const base: OpeningClock = { phase: 'pairing', closesAt: 1_000 * DAY, unlocksAt: 0, full: false, teamSettled: false }
const opening = registry.find((e) => e.id === 'northfield-opening')!

describe('platform map', () => {
  it('lists exactly what the agent registry admits, with a plain name for each', () => {
    expect(PLATFORM.map((i) => i.id).sort()).toEqual(registry.map((e) => e.id).sort())
    for (const i of PLATFORM) expect(i.name).not.toBe('Agent market')
  })
  it('names come from the map, and unknown ids never echo raw', () => {
    expect(alertMarket('base-engine')).toBe('Base Sepolia market')
    expect(alertMarket('northfield-opening')).toBe('Northfield Solar opening (example)')
    expect(instanceName('<script>')).toBe('Agent market')
  })
  it('every registered entry uses a described kind and only that kind’s checks', () => {
    for (const e of registry) {
      if (e.id === 'wrapped-market') continue
      expect(PRODUCT_KINDS[e.kind]).toBeDefined()
      for (const s of e.skills) expect(PRODUCT_KINDS[e.kind].skills).toContain(s.name)
    }
  })
})

describe('openings are added by description only', () => {
  it('the example opening is registered with the deadlines check', () => {
    expect(opening).toMatchObject({ kind: 'opening', chainId: 84532, skills: [{ name: 'deadlines' }] })
  })
  it('refuses an opening at an unreviewed address', () => {
    expect(EntrySchema.safeParse({ ...opening, address: '0x000000000000000000000000000000000000dEaD' }).success).toBe(false)
  })
  it('refuses checks the opening description does not list', () => {
    expect(EntrySchema.safeParse({ ...opening, skills: [{ name: 'ops', cadenceSecs: 900 }] }).success).toBe(false)
  })
  it('refuses the deadlines check on a market', () => {
    const market = registry.find((e) => e.id === 'robinhood-engine')!
    expect(EntrySchema.safeParse({ ...market, skills: [{ name: 'deadlines', cadenceSecs: 3600 }] }).success).toBe(false)
  })
})

describe('opening deadlines', () => {
  it('stays quiet while pairing has more than a week left', () => {
    expect(openingDeadlines(base, base.closesAt - 8 * DAY)).toEqual([])
  })
  it('notes the last week of pairing', () => {
    expect(openingDeadlines(base, base.closesAt - 3 * DAY)).toEqual([expect.objectContaining({ type: 'notice', title: OPENING_TITLES.closingSoon })])
  })
  it('escalates once pairing is over: anyone can close it', () => {
    expect(openingDeadlines(base, base.closesAt)).toEqual([expect.objectContaining({ type: 'escalation', audience: 'operations', title: OPENING_TITLES.closeDue })])
  })
  it('escalates early when the cap is reached', () => {
    expect(openingDeadlines({ ...base, full: true }, base.closesAt - 20 * DAY)[0].title).toBe(OPENING_TITLES.closeDue)
  })
  it('after the 14-day grace, says anyone can switch it to refunds instead', () => {
    const out = openingDeadlines(base, base.closesAt + REFUND_GRACE_SECS)
    expect(out).toHaveLength(1)
    expect(out[0].title).toBe(OPENING_TITLES.refundDue)
  })
  it('tells the issuer when the team lock ends, until the team claims', () => {
    const opened = { ...base, phase: 'opened' as const, unlocksAt: 2_000 * DAY }
    expect(openingDeadlines(opened, 2_000 * DAY - 1)).toEqual([])
    expect(openingDeadlines(opened, 2_000 * DAY)).toEqual([expect.objectContaining({ audience: 'issuer', title: OPENING_TITLES.teamUnlocked })])
    expect(openingDeadlines({ ...opened, teamSettled: true }, 2_000 * DAY)).toEqual([])
  })
  it('once an opening missed, only tells the team until it takes its tokens back', () => {
    expect(openingDeadlines({ ...base, phase: 'missed' }, base.closesAt + 30 * DAY)).toEqual([expect.objectContaining({ audience: 'issuer', title: OPENING_TITLES.teamRefund })])
    expect(openingDeadlines({ ...base, phase: 'missed', teamSettled: true }, base.closesAt + 30 * DAY)).toEqual([])
  })
})

describe('opening wording reaches people unchanged', () => {
  it('alerts keep the exact code-owned titles', () => {
    for (const t of Object.values(OPENING_TITLES)) expect(alertTitle(t)).toBe(t)
  })
  it('the OS explains each escalation and names who can act', () => {
    expect(explainProblem(OPENING_TITLES.closeDue).facts).toContainEqual(['What to call', 'close()'])
    expect(explainProblem(OPENING_TITLES.refundDue).facts).toContainEqual(['What to call', 'abandon()'])
    expect(noticeTitle(OPENING_TITLES.closingSoon)).toBe('Pairing closes within 7 days.')
  })
})
