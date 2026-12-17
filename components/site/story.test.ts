import { describe, expect, it } from 'vitest'
import { impactPct } from '@/lib/earn/depth'

describe('depth slider maths (x·y = k, split evenly)', () => {
  it('a $1,000 buy lifts the price more than a $1,000 sale drops it', () => {
    expect(impactPct(10_000, 'buy')).toBeCloseTo(44, 5)
    expect(impactPct(10_000, 'sell')).toBeCloseTo(30.5556, 3)
    expect(impactPct(100_000, 'sell')).toBeCloseTo(3.8831, 3)
  })
  it('a deep market barely moves', () => {
    expect(impactPct(10_000_000, 'buy')).toBeCloseTo(0.040004, 5)
    expect(impactPct(10_000_000, 'sell')).toBeLessThan(0.05)
  })
})
