import { qualifierAdversarial, qualifierGood } from '../../../evals/agentic/explain/qualifier-cases'
import { describe, expect, it } from 'vitest'
import {
  checkFaithful,
  forbiddenCheck,
  loadBearingTokens,
  polarityCheck,
  statusCheck,
  type Field,
} from './faithful'

const field = (value: string | null, status: Field['status'] = 'stated'): Field => ({
  value,
  status,
  citations: [],
  reason: 'verified_quote',
})
const passes = (plain: string, source: string) =>
  checkFaithful(plain, 'stated', [field(source)]).length === 0

describe('load-bearing tokens', () => {
  it.each([
    ['$5M', '$5,000,000'],
    ['$5M', 'USD 5 million'],
    ['5 million', 'five million'],
    ['twenty-five basis points', '0.25%'],
    ['twenty one days', '21 days'],
    ['thirty days', '30 days'],
    ['one hundred thousand', '100000'],
    ['.5%', '0.5%'],
    ['-0.025%', '-2.5 bps'],
    ['0%', '0.00%'],
    ['two billion', '2000000000'],
    ['one business day', '1 business day'],
    ['United States', 'US'],
    ['United Kingdom', 'UK'],
    ['British Virgin Islands', 'BVI'],
  ])('normalizes %s and %s', (a, b) => expect(loadBearingTokens(a)).toEqual(loadBearingTokens(b)))
  it.each([
    ['$5M', '$6M'],
    ['$5M', '$5K'],
    ['$5M', '€5M'],
    ['25 bps', '25%'],
    ['5%', '-5%'],
    ['5%', '.5%'],
    ['30 calendar days', '30 calendar months'],
    ['daily', 'monthly'],
    ['next business day', 'next business month'],
    ['7 days', '7 hours'],
    ['one business day', 'one day'],
    ['T+1', 'T+2'],
    ['December 8, 2026', 'December 9, 2026'],
    ['2026-12-08', '2026-08-12'],
    ['US', 'UK'],
    ['Switzerland', 'Singapore'],
    ['Paxos', 'BlackRock'],
    ['USDC', 'USDT'],
    ['USD 5', 'EUR 5'],
    ['9007199254740992', '9007199254740993'],
    ['Paxos', 'vanguard'],
    ['ERC20', 'erc21'],
    ['twenty days', 'thirty days'],
  ])('rejects a change from %s to %s', (source, plain) => expect(passes(plain, source)).toBe(false))
  it('permits omission of a load-bearing token', () =>
    expect(passes('The fee is paid by holders.', 'The fee is 25 bps, paid by holders.')).toBe(true))
  it('does not ignore a new entity at sentence start', () =>
    expect(passes('Vanguard holds the gold.', 'Paxos holds the gold.')).toBe(false))
  it('checks lowercase country names', () =>
    expect(passes('The issuer is in canada.', 'The issuer is in Switzerland.')).toBe(false))
})

describe('status lock', () => {
  it.each(['Not stated.', 'Unclear.', 'Unknown.', 'Not documented in the sources.'])(
    'accepts fixed unknown wording: %s',
    (plain) => {
      expect(checkFaithful(plain, 'unknown', [field(null, 'unknown')])).toEqual([])
    },
  )
  it.each([
    'It is in the US.',
    'Unclear, but it is in the US.',
    'The issuer is known; not stated.',
  ])('rejects unknown becoming a claim: %s', (plain) => {
    expect(statusCheck(plain, 'unknown', [field(null, 'unknown')])).toBe(false)
  })
  it('locks status in both directions and across multiple references', () => {
    expect(statusCheck('Not stated.', 'unknown', [field('US')])).toBe(false)
    expect(statusCheck('US', 'stated', [field(null, 'unknown')])).toBe(false)
    expect(statusCheck('US', 'stated', [field('US'), field('US and BVI', 'conflicting')])).toBe(
      false,
    )
  })
  it('requires conflict marker and complete sides', () => {
    const refs = [field('The table says US; the disclosure says BVI.', 'conflicting')]
    expect(
      statusCheck(
        'The documents disagree. The table says US; the disclosure says BVI.',
        'conflicting',
        refs,
      ),
    ).toBe(true)
    expect(statusCheck('The documents disagree. The table says US.', 'conflicting', refs)).toBe(
      false,
    )
    expect(statusCheck('The table says US; the disclosure says BVI.', 'conflicting', refs)).toBe(
      false,
    )
  })
})

describe('polarity', () => {
  it.each([
    'not',
    'no',
    'cannot',
    'never',
    'only',
    'except',
    'unless',
    'excluding',
    'restricted',
    'may not',
    "can't",
    'without',
  ])('checks %s in both directions', (marker) => {
    const source = `Transfers ${marker} allowed.`
    expect(polarityCheck(source, source)).toBe(true)
    expect(polarityCheck('Transfers allowed.', source)).toBe(false)
    expect(polarityCheck(source, 'Transfers allowed.')).toBe(false)
  })
  it('does not allow a negation to cover a dropped limiter', () => {
    expect(
      polarityCheck('Not available to US persons.', 'Only non-US persons; no US persons.'),
    ).toBe(false)
  })
})

describe('forbidden claims', () => {
  it.each([
    'guaranteed',
    'risk-free',
    'risk free',
    'safe',
    'insured',
    'protected',
    'always',
    'instant',
    'instantly',
    'anytime',
    'no risk',
    "can't lose",
    'FDIC',
    'backed 1:1',
    'backed 1 to 1',
    'backed 1-1',
    'backed one-to-one',
    'you should',
    'good investment',
    'recommend',
  ])('checks %s against exact source phrase', (phrase) => {
    expect(forbiddenCheck(`It is ${phrase}.`, 'A fund interest.')).toBe(false)
    expect(forbiddenCheck(`It is ${phrase}.`, `The source says it is ${phrase}.`)).toBe(true)
  })
  it('does not let the presence of guarantee authorize guaranteed', () => {
    expect(forbiddenCheck('Guaranteed.', 'Not a guarantee.')).toBe(false)
  })
})

describe('order and scope', () => {
  it.each([
    ['The issuer redeems tokens.', 'The issuer redeemed tokens.'],
    ['The issuer processes redemption.', 'The issuer processes redemptions.'],
    ['The requests are processed.', 'The requests process.'],
    ['The fee is $5M.', 'The fee is USD 5 million.'],
    ['The fee is 25 bps.', 'The fee is 0.25%.'],
    ['The request takes 1 business day.', 'The request takes one business day.'],
  ])('permits simple stems and normalized quantities: %s', (plain, source) => {
    expect(passes(plain, source)).toBe(true)
  })
  it.each([
    ['The issuer pays the holder.', 'The holder pays the issuer.'],
    ['The fee is 5%; the yield is 1%.', 'The fee is 1%; the yield is 5%.'],
    [
      'The issuer pays fees. The holder receives gold.',
      'The holder receives gold. The issuer pays fees.',
    ],
    ['The issuer pays fees twice twice.', 'The issuer pays fees twice.'],
    ['The holder redeems.', 'The holder buys.'],
    ['The maximum is USD 5.', 'The minimum is USD 5.'],
    ['The payment is before settlement.', 'The payment is after settlement.'],
  ])('rejects reordered or novel content: %s', (plain, source) => {
    expect(checkFaithful(plain, 'stated', [field(source)])).toContain('order')
  })
  it.each([
    ['No redemption fees.', 'No insurance; redemption fees apply.'],
    ['Only holders may redeem.', 'Only approved holders may redeem.'],
    ['The fee is at least USD 50.', 'The fee is at least USD 5; delivery costs USD 50.'],
    ['The fund is subject to fees.', 'The fund is subject to approval; fees apply.'],
    ['The fund is limited to gold.', 'The fund is limited to investors; gold is held.'],
    ['No. Insurance is available.', 'No insurance is available.'],
  ])('rejects moved scope even when the words are a subsequence: %s', (plain, source) => {
    expect(checkFaithful(plain, 'stated', [field(source)])).toContain('scope')
  })
  it('can choose a later repeated marker with the matching scope', () => {
    expect(passes('No delivery.', 'No insurance; no delivery.')).toBe(true)
    expect(passes('The gold is not insured.', 'The gold is not delivered; not insured.')).toBe(true)
  })
  it('preserves referenced field order and does not borrow scope across fields', () => {
    const refs = [field('The issuer appoints the custodian.'), field('The custodian holds gold.')]
    expect(
      checkFaithful('The issuer appoints the custodian. The custodian holds gold.', 'stated', refs),
    ).toEqual([])
    expect(
      checkFaithful('The custodian holds gold. The issuer appoints the custodian.', 'stated', refs),
    ).toContain('order')
    expect(
      checkFaithful('No delivery.', 'stated', [
        field('No insurance.'),
        field('Delivery is available.'),
      ]),
    ).toContain('scope')
  })
  it('allows only fixed status framing around a full conflict', () => {
    const source = 'The table says US; the disclosure says BVI.'
    expect(
      checkFaithful(`The documents disagree. ${source}`, 'conflicting', [
        field(source, 'conflicting'),
      ]),
    ).toEqual([])
    expect(
      checkFaithful(`The documents disagree. ${source} The issuer pays.`, 'conflicting', [
        field(source, 'conflicting'),
      ]),
    ).toContain('order')
  })
})

describe('atomic qualifiers and coordinators', () => {
  it.each(qualifierAdversarial)('rejects $name', ({ source, plain }) => {
    expect(passes(plain, source)).toBe(false)
  })
  it.each(qualifierGood)('accepts $name', ({ source, plain }) => {
    expect(passes(plain, source)).toBe(true)
  })
  it('selects a complete later occurrence, not a partial earlier qualifier', () => {
    expect(
      passes(
        'Holders redeem if approved.',
        'Holders redeem if approved professionals. Holders redeem if approved.',
      ),
    ).toBe(true)
    expect(passes('Holders redeem if approved.', 'Holders redeem if approved professionals.')).toBe(
      false,
    )
  })
  it('requires both and either when their joined content is kept', () => {
    expect(
      passes(
        'Approval and accreditation are required.',
        'Both approval and accreditation are required.',
      ),
    ).toBe(false)
    expect(
      passes(
        'Approval or accreditation is required.',
        'Either approval or accreditation is required.',
      ),
    ).toBe(false)
  })
  it('does not borrow a qualifier from another referenced field', () => {
    expect(
      checkFaithful('Holders redeem. Custodians redeem if approved.', 'stated', [
        field('Holders redeem if approved.'),
        field('Custodians redeem if approved.'),
      ]),
    ).toContain('qualifiers')
  })
})
