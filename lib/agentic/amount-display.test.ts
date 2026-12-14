import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { fixture } from '@/evals/agentic/capital/scenarios'
import { capitalFacts } from './capital/facts'
import { answer, checkAnswer } from './capital/answer'
import { cycleAmounts, displayCapitalFact, displayInboxTitle } from './amount-display'
import { TokenAmounts } from '@/app/app/agentic/_components/TokenAmounts'

it('formats only presentation; the raw fact checker continues to reject changed amounts', () => {
  const snapshot = fixture()
  const facts = capitalFacts(snapshot)
  const value = facts.find((fact) => fact.id === 'lp:value')!
  expect(displayCapitalFact(value, snapshot.positions[0])).toBe('Current marked value: 1.00 USDC.')
  expect(value.text).toContain('1000000 base units')
  const raw = answer(snapshot, '')
  expect(checkAnswer(snapshot, { sentences: raw.sentences })).toBe(true)
  raw.sentences = raw.sentences.map((sentence) => ({
    ...sentence,
    text: sentence.citations.includes(value.id)
      ? displayCapitalFact(value, snapshot.positions[0])
      : sentence.text,
  }))
  expect(checkAnswer(snapshot, { sentences: raw.sentences })).toBe(false)
})
it('renders journal balances and planned amounts with raw detail lines, never scaling ticks or shares', () => {
  const usdc = '0x036cbd53842c5426634e7929541ec2318f3dcf7e'
  const rows = cycleAmounts({
    snapshot: {
      chainId: 84532,
      tick: 100,
      shares: '999',
      quoteIndex: 0,
      nav: '3000000',
      balances: [{ token: usdc, decimals: 6, engine: '3000000', idle: '0' }],
    },
  })
  const html = renderToStaticMarkup(createElement(TokenAmounts, { rows }))
  expect(html).toContain('3.00 USDC')
  expect(html).toContain('Raw: 3000000 base units')
  expect(html).not.toContain('999')
  expect(rows.map((row) => row.label)).toEqual(['Engine cash', 'Idle adapter', 'Marked NAV'])
})
it('formats existing inbox funding text without changing its recorded evidence', () => {
  const title =
    'USDC balance 3000000 atomic; ETH 13600000000000000 wei; exact WETH requirement remains in preflight.'
  expect(displayInboxTitle(title)).toBe(
    'USDC balance 3.00 USDC; ETH 0.0136 ETH; exact WETH requirement remains in preflight.',
  )
})
