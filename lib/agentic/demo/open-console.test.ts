import { afterEach, expect, it, vi } from 'vitest'
const spawn = vi.hoisted(() => vi.fn(() => ({ on: vi.fn() })))
vi.mock('node:child_process', () => ({ spawn }))
import { consoleUrl, openConsole } from './open-console'
afterEach(() => { vi.unstubAllGlobals(); spawn.mockClear() })
it('opens only the loopback console after HTTP 200', async () => {
  const fetch = vi.fn(async () => ({ status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await openConsole()
  expect(fetch).toHaveBeenCalledWith(consoleUrl, expect.objectContaining({ redirect: 'error' }))
  expect(spawn).toHaveBeenCalledWith(expect.any(String), [consoleUrl], { stdio: 'ignore' })
})
it('does not open a browser for an aborted launcher', async () => {
  await openConsole(AbortSignal.abort())
  expect(spawn).not.toHaveBeenCalled()
})
