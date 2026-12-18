import { describe, expect, it, vi } from 'vitest'
import { createEmbeddedWalletProvisioner, isAlreadyProvisionedError } from './embeddedWalletProvisioning'

function harness(results: Array<'ok' | Error>) {
  const deferreds: Array<{ resolve: () => void; reject: (e: unknown) => void }> = []
  const createWallet = vi.fn(
    () => new Promise<void>((resolve, reject) => deferreds.push({ resolve, reject })),
  )
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  const schedule = (fn: () => void, ms: number) => {
    const t = { fn, ms, cancelled: false }
    timers.push(t)
    return () => { t.cancelled = true }
  }
  const onRetryDue = vi.fn()
  const p = createEmbeddedWalletProvisioner({ createWallet, onRetryDue, schedule, backoffMs: [10, 20] })
  const settle = async (i: number) => {
    const r = results[i]
    if (r === 'ok') deferreds[i].resolve()
    else deferreds[i].reject(r)
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  }
  const fire = (i: number) => { if (!timers[i].cancelled) timers[i].fn() }
  return { p, createWallet, onRetryDue, timers, settle, fire }
}

describe('embedded wallet provisioning (PLATFORM-04)', () => {
  it('keeps exactly one create in flight', () => {
    const h = harness(['ok'])
    h.p.request('u1'); h.p.request('u1'); h.p.request('u1')
    expect(h.createWallet).toHaveBeenCalledTimes(1)
  })

  it('retries a failed create with backoff, bounded by the attempt limit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = harness([new Error('network'), new Error('network'), new Error('network')])
    h.p.request('u1')
    await h.settle(0)
    expect(h.p.state()).toMatchObject({ inFlight: false, attempts: 1, retryPending: true })
    h.p.request('u1') // backoff not elapsed: no second create
    expect(h.createWallet).toHaveBeenCalledTimes(1)
    expect(h.timers[0].ms).toBe(10)
    h.fire(0)
    expect(h.onRetryDue).toHaveBeenCalledTimes(1)
    h.p.request('u1')
    expect(h.createWallet).toHaveBeenCalledTimes(2)
    await h.settle(1)
    expect(h.timers[1].ms).toBe(20)
    h.fire(1); h.p.request('u1')
    await h.settle(2)
    // Third failure exhausts the budget (1 + 2 retries): no more timers, no more creates.
    expect(h.timers).toHaveLength(2)
    h.p.request('u1')
    expect(h.createWallet).toHaveBeenCalledTimes(3)
    warn.mockRestore()
  })

  it('treats "already has an embedded wallet" as success', async () => {
    const h = harness([new Error('User already has an embedded wallet')])
    h.p.request('u1')
    await h.settle(0)
    expect(h.p.state()).toMatchObject({ settled: true, retryPending: false })
    h.p.request('u1')
    expect(h.createWallet).toHaveBeenCalledTimes(1)
  })

  it('a different user (or logout) starts fresh, without overlapping an in-flight create', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = harness([new Error('network'), 'ok'])
    h.p.request('u1')
    h.p.reset() // logout while u1's create is still in flight
    h.p.request('u2')
    expect(h.createWallet).toHaveBeenCalledTimes(1) // slot still held by the stale create
    await h.settle(0)
    expect(h.timers).toHaveLength(0) // stale failure schedules nothing for u2
    expect(h.onRetryDue).toHaveBeenCalledTimes(1) // but asks the caller to re-evaluate
    h.p.request('u2')
    expect(h.createWallet).toHaveBeenCalledTimes(2)
    await h.settle(1)
    expect(h.p.state()).toMatchObject({ userId: 'u2', settled: true, attempts: 1 })
    warn.mockRestore()
  })

  it('reset cancels a pending retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = harness([new Error('network')])
    h.p.request('u1')
    await h.settle(0)
    h.p.reset()
    expect(h.timers[0].cancelled).toBe(true)
    warn.mockRestore()
  })

  it('recognises the benign already-provisioned error only', () => {
    expect(isAlreadyProvisionedError(new Error('User already has an embedded wallet'))).toBe(true)
    expect(isAlreadyProvisionedError(new Error('network error'))).toBe(false)
  })
})
