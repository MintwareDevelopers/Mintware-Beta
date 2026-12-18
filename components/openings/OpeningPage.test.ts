import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { OpeningPage, FillBar } from './OpeningPage'
import OpeningRoute from '@/app/app/(personal)/openings/[slug]/page'
import { OPENINGS, getOpening, openingNumbers, pairPreview, type Opening } from '@/lib/openings/openings'

const example = getOpening('northfield-solar')!
const html = (o: Opening) => renderToStaticMarkup(createElement(OpeningPage, { o }))
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;|’/g, "'").replace(/\s+/g, ' ')

describe('opening numbers', () => {
  it('derives the cap, fill and the open test from the terms', () => {
    const n = openingNumbers(example)
    expect(n.cap).toBe(100_000)
    expect(n.fill).toBeCloseTo(0.624)
    expect(n.needFill).toBeCloseTo(0.3)
    expect(n.willOpen).toBe(true)
  })
  it('needs both the money and the people', () => {
    expect(openingNumbers({ ...example, backers: 10 }).willOpen).toBe(false)
    expect(openingNumbers({ ...example, matched: 20_000 }).willOpen).toBe(false)
  })
  it('never shows a fill past 100%', () => {
    expect(openingNumbers({ ...example, matched: 250_000 }).fill).toBe(1)
  })
  it('splits a backer half USDC, half token at the opening price, capped per wallet', () => {
    expect(pairPreview(example, 500)).toEqual({ amount: 500, usdcPart: 250, tokenPart: 2_500, capped: false })
    const big = pairPreview(example, 9_000)
    expect(big.amount).toBe(5_000)
    expect(big.capped).toBe(true)
    expect(pairPreview(example, -5).amount).toBe(0)
  })
})

describe('opening page', () => {
  it('tells the story in plain words and labels the example', () => {
    const t = text(html(example))
    expect(t).toContain('Northfield Solar is opening its market')
    expect(t).toContain("Your USDC doesn't sit still")
    expect(t).toContain('everyone gets their USDC back in full')
    expect(t).toContain('$62,400')
    expect(t).toContain('of $100,000')
    expect(t).toContain('Example only')
    expect(t).toContain('Not set yet')
  })
  it('cannot be paired while it is an example', () => {
    expect(html(example)).toMatch(/<button[^>]*disabled=""[^>]*>Pair USDC<\/button>/)
  })
  it('avoids banned words', () => {
    const t = text(html(example)).toLowerCase()
    for (const w of ['guaranteed', 'savings', 'apy', 'invest', 'deposit']) expect(t).not.toContain(w)
  })
  it('marks the current step and shows each phase label', () => {
    expect(text(html(example))).toContain('Now')
    for (const [phase, label] of [['upcoming', 'Opens soon'], ['opened', 'Market open'], ['missed', 'Did not open']] as const)
      expect(text(html({ ...example, phase }))).toContain(label)
  })
  it('says when the market is short of opening', () => {
    expect(text(html({ ...example, matched: 10_000 }))).toContain('everyone is refunded')
  })
  it('back link goes to the markets page', () => {
    expect(html(example)).toContain('href="/app/markets"')
  })
})

describe('fill bar', () => {
  it('describes the fill and the opening mark for screen readers', () => {
    expect(renderToStaticMarkup(createElement(FillBar, { fill: 0.624, need: 0.3, met: true }))).toContain('62% paired. The market can open at 30%.')
  })
})

describe('opening route', () => {
  it('renders a known opening', async () => {
    const el = await OpeningRoute({ params: Promise.resolve({ slug: OPENINGS[0].slug }) })
    expect(text(renderToStaticMarkup(el))).toContain('is opening its market')
  })
  it('404s an unknown one', async () => {
    await expect(OpeningRoute({ params: Promise.resolve({ slug: 'nope' }) })).rejects.toThrow()
  })
})
