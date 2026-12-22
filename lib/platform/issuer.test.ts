import { describe, expect, it } from 'vitest'
import type { OpeningView } from '@/lib/openings/openings'
import type { OpeningLive } from '@/lib/openings/read'
import { OPENING_TITLES, openingDeadlines } from './deadlines'
import { openingTeamTodo } from './issuer'

const TEAM = '0xAF8E000000000000000000000000000000000001'
const OTHER = '0x0000000000000000000000000000000000000002'
const UNLOCK = 1_806_000_000
const view: OpeningView = { phase: 'open', price: 0.1, teamTokens: 1000, cap: 100.11, matched: 5, backers: 1, minFill: 20, walletCap: 50,
  lockDays: 90, closesAt: 1_798_222_644, closesOn: '25 Dec 2026', unlocksOn: null, due: false, recent: [] }
const live = (t: Partial<OpeningLive['team']> = {}): Pick<OpeningLive, 'team' | 'unlocksAt'> =>
  ({ unlocksAt: UNLOCK, team: { address: TEAM, committed: true, settled: false, shares: '400000000000000000000', ...t } })
const todo = (v: Partial<OpeningView>, t: Partial<OpeningLive['team']> = {}, now = UNLOCK - 1, held = 0n, wallet: string | null = TEAM.toLowerCase()) =>
  openingTeamTodo({ ...view, ...v }, live(t), wallet ?? undefined, held, now)

describe('an issuer team’s to-do for its opening', () => {
  it('is only for the team’s own wallet', () => {
    expect(todo({}, {}, 0, 0n, OTHER)).toBeNull()
    expect(todo({}, {}, 0, 0n, null)).toBeNull()
    expect(todo({}, { committed: false })).toBeNull()
  })
  it('before pairing: the team puts up its tokens, then waits while Mintware connects the market', () => {
    const v = { ...view, phase: 'upcoming' as const }
    const ask = openingTeamTodo(v, { ...live({ committed: false }), phase: 'created' }, TEAM, 0n, 0)!
    expect(ask).toMatchObject({ title: 'Put up your tokens to start the opening', action: 'commit' })
    expect(ask.detail).toContain('1,000 tokens')
    expect(ask.detail).toContain('25 Dec 2026')
    expect(openingTeamTodo(v, { ...live({ committed: false }), phase: 'created' }, OTHER, 0n, 0)).toBeNull()
    expect(openingTeamTodo(v, { ...live(), phase: 'committed' }, TEAM, 0n, 0)).toMatchObject({ title: 'Your tokens are in', waiting: true })
  })
  it('while pairing: waiting, with what happens either way', () => {
    const t = todo({})!
    expect(t).toMatchObject({ title: 'Pairing is open until 25 Dec 2026', waiting: true })
    expect(t.detail).toContain('$20')
    expect(t.detail).toContain('1,000 tokens back')
    expect(todo({ matched: 25 })!.detail).toContain('locked for 90 days')
  })
  it('once due: anyone can close it, the team included', () => {
    expect(todo({ due: true })).toMatchObject({ title: 'Pairing has ended', action: 'close' })
  })
  it('if it misses: take the tokens back, then nothing', () => {
    expect(todo({ phase: 'missed' })).toMatchObject({ action: 'claim_team' })
    expect(todo({ phase: 'missed' }, { settled: true })).toBeNull()
  })
  it('if it opens: locked until the date, then claim, then take out', () => {
    const locked = todo({ phase: 'opened' })!
    expect(locked.title).toBe('Your share unlocks on 25 Mar 2027')
    expect(locked.detail).toContain('400 market shares')
    expect(locked.action).toBeUndefined()
    expect(todo({ phase: 'opened' }, {}, UNLOCK)).toMatchObject({ action: 'claim_team' })
    expect(todo({ phase: 'opened' }, { settled: true }, UNLOCK, 2n * 10n ** 20n)).toMatchObject({ action: 'take_out' })
    expect(todo({ phase: 'opened' }, { settled: true }, UNLOCK)).toBeNull()
  })
  it('never uses the banned words', () => {
    const all = [todo({}), todo({ matched: 25 }), todo({ due: true }), todo({ due: true, matched: 25 }), todo({ phase: 'missed' }),
      todo({ phase: 'opened' }), todo({ phase: 'opened' }, {}, UNLOCK), todo({ phase: 'opened' }, { settled: true }, UNLOCK, 1n),
      openingTeamTodo(view, { ...live(), phase: 'created' }, TEAM, 0n, 0), openingTeamTodo(view, { ...live(), phase: 'committed' }, TEAM, 0n, 0)]
    for (const t of all) expect(`${t!.title} ${t!.detail}`).not.toMatch(/invest|deposit|savings|guarantee|APY/i)
  })
})

describe('the team’s refund date in the agents’ deadlines', () => {
  it('tells the issuer once an opening misses, until the team settles', () => {
    const c = { phase: 'missed' as const, closesAt: 100, unlocksAt: 0, full: false, teamSettled: false }
    expect(openingDeadlines(c, 200)).toEqual([expect.objectContaining({ audience: 'issuer', title: OPENING_TITLES.teamRefund, at: 100 })])
    expect(openingDeadlines({ ...c, teamSettled: true }, 200)).toEqual([])
  })
})
