import { afterEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ exec: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile: mock.exec }))
vi.mock('node:util', () => ({ promisify: () => mock.exec }))
vi.mock('./configured-read', () => ({ trustEnvironment: () => ({}) }))
import { configuredRwaRead } from './configured-read-process'
afterEach(() => vi.resetAllMocks())
it('preserves the sanitized child failure label without leaking RPC argv or stderr', async () => {
  mock.exec.mockRejectedValue(Object.assign(Error('command https://secret.invalid/key'), { stderr: 'rpc_all_endpoints_failed\n' }))
  await expect(configuredRwaRead(`0x${'1'.repeat(40)}`, 'https://secret.invalid/key', 1n, false)).rejects.toThrow(/^rpc_all_endpoints_failed$/)
  mock.exec.mockRejectedValue(Object.assign(Error('command https://secret.invalid/key'), { stderr: 'provider failure https://secret.invalid/key' }))
  await expect(configuredRwaRead(`0x${'1'.repeat(40)}`, 'https://secret.invalid/key', 1n, false)).rejects.toThrow(/^unexpected_error$/)
})
