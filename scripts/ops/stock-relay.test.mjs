import { describe, expect, it } from 'vitest'
import { crossCheck, decide } from './stock-relay.mjs'

const now = 1_800_000_000n
const base = { now, real: { round: 7n, answer: 39_326_000_000n, updatedAt: now - 600n }, copy: { answer: 1n, updatedAt: now - 3000n }, testnetSession: 0, lastMirroredRound: 7n }

describe('stock relay decision', () => {
  it('mirrors every new mainnet round, even when the testnet market is closed', () => {
    expect(decide({ ...base, lastMirroredRound: 6n, testnetSession: 3 }).push).toBe(true)
    expect(decide({ ...base, lastMirroredRound: undefined }).push).toBe(true)
  })
  it('keeps the copy alive in session only while the real round is within its heartbeat', () => {
    expect(decide(base)).toMatchObject({ push: true, reason: 'keep-alive in session' })
    expect(decide({ ...base, real: { ...base.real, updatedAt: now - 27n * 3600n } }).push).toBe(false)
  })
  it('never refreshes a closed market or a fresh copy', () => {
    expect(decide({ ...base, testnetSession: 3 }).push).toBe(false)
    expect(decide({ ...base, copy: { ...base.copy, updatedAt: now - 60n } }).push).toBe(false)
  })
  it('refuses a non-positive answer', () => {
    expect(decide({ ...base, real: { ...base.real, answer: 0n }, lastMirroredRound: 1n }).push).toBe(false)
  })
})

describe('LI.FI cross-check', () => {
  it('passes within 2% and blocks beyond it', () => {
    expect(crossCheck(39_326_000_000n, '391.7964214513257')).toMatchObject({ ok: true, checked: true, bps: 37n })
    expect(crossCheck(39_326_000_000n, '380')).toMatchObject({ ok: false, checked: true })
    expect(crossCheck(39_326_000_000n, '402')).toMatchObject({ ok: false, checked: true })
  })
  it('falls back to Chainlink only when LI.FI gives no usable price', () => {
    for (const p of [undefined, '', 'NaN', '0', 'abc', '1e3']) expect(crossCheck(39_326_000_000n, p)).toMatchObject({ ok: true, checked: false })
  })
})
