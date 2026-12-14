import { afterEach, expect, it, vi } from 'vitest'
import { assertLocalForkRpc } from './chains'
import * as state from './ops/state'
import { executeDecision } from './ops/execute'
import { decide } from './ops/decide'
import { snapshot, policy } from '@/evals/agentic/ops/fixtures'
afterEach(() => vi.restoreAllMocks())

it('refuses a remote Anvil-looking endpoint before constructing a transport or sending', async () => {
  const sendRawTransaction = vi.fn()
  const client = {
    getChainId: vi.fn(async () => 31337),
    request: vi.fn(async () => 'anvil/v1'),
    sendRawTransaction,
  }
  const rpc = vi.spyOn(state, 'rpcClient').mockReturnValue(client as never)
  const input = { ...snapshot, fees: ['1000000000000000000', '0'] as [string, string] }
  const decision = decide(input, policy).find((item) => item.mode !== 'none')!
  expect(decision).toBeDefined()
  await expect(
    executeDecision(input, policy, decision, {
      client: client as never,
      executeLocal: true,
      rpc: 'http://anvil.example.test:8545',
    })
  ).rejects.toThrow('local_fork_rpc_required')
  expect(rpc).not.toHaveBeenCalled()
  expect(client.getChainId).not.toHaveBeenCalled()
  expect(sendRawTransaction).not.toHaveBeenCalled()
})
it.each([
  'http://127.0.0.1.evil.test',
  'http://user@remote.test',
  'http://0.0.0.0',
  'http://[::ffff:127.0.0.1]',
])('rejects deceptive host %s', (url) => {
  expect(() => assertLocalForkRpc(url)).toThrow('local_fork_rpc_required')
})
