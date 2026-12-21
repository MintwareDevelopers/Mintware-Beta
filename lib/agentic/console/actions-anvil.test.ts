import { registry } from '../supervisor/registry'
import { expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, http, encodeFunctionData, toHex, type Hex } from 'viem'
import { PREPARED_ACTION_ABI } from '@/lib/web3/artifacts/preparedActions'
import { OpsStore } from '../ops/store'
import { readActions, simulateAction, recordSubmission } from './actions'
import { runOnce } from '../supervisor/run'

it('local Anvil: impersonated keeper sends reviewed calldata; next supervisor pass verifies it', async context => {
  const anvil = join(homedir(), '.foundry/bin/anvil')
  if (!existsSync(anvil)) {
    const reason = 'SKIP: Anvil absent; local keeper round trip not run'
    console.warn(reason)
    context.skip(reason)
    return
  }
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as {port: number}).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  const root = await mkdtemp(join(tmpdir(), 't54-anvil-'))
  const child = spawn(anvil, ['--host', '127.0.0.1', '--port', String(port), '--chain-id', '31337', '--silent'], { cwd: root, stdio: 'ignore' })
  const transport = http(`http://127.0.0.1:${port}`, { retryCount: 0, timeout: 1000 }), client = createPublicClient({ transport })
  const rpc = (method: string, params: unknown[]) => client.request({ method, params } as never)
  const keeper = '0x0000000000000000000000000000000000001234', target = '0x0000000000000000000000000000000000005678'
  try {
    for (let i = 0; ; i++) {
      try { expect(await client.getChainId()).toBe(31337); break } catch (error) {
        if (i >= 50 || child.exitCode !== null) throw error
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    expect(await rpc('web3_clientVersion', [])).toMatch(/anvil/i)
    // Minimal EVM keeper fixture: reject every caller except keeper; store first ABI arg in slot 0.
    // No fork/upstream provider, secrets, compiler download or production deployment involved.
    await rpc('anvil_setCode', [target, `0x3373${keeper.slice(2)}14601d575f5ffd5b6004355f5500`])
    await rpc('anvil_setBalance', [keeper, toHex(10n ** 18n)])
    const block = await client.getBlock(), store = new OpsStore(root)
    const p = { chainId: 31337, to: target, from: keeper, value: 0 as const,
      data: encodeFunctionData({ abi: PREPARED_ACTION_ABI, functionName: 'postAppraisal', args: [42, block.timestamp, `0x${'ab'.repeat(32)}` as Hex, block.timestamp + 3600n, 0n, '0x1234'] }),
      reason: 'Update the keeper appraisal to tick 42', simulation: { ok: true, block: String(block.number) }, snapshotBlock: String(block.number), expiresAt: new Date(Date.now() + 900000).toISOString() }
    await client.call({ account: keeper, to: target, data: p.data })
    await expect(client.call({ account: target, to: target, data: p.data })).rejects.toThrow()
    await store.append({ kind: 'inbox', item: { id: 'a'.repeat(64), scope: 'local-keeper', title: p.reason, type: 'prepared', state: 'open', transaction: p, evidence: ['local keeper fixture'] } })
    const [action] = await readActions(store)
    expect(await simulateAction(store, action.id, { account: keeper, chainId: 31337, to: target, data: p.data, value: 0 }, () => client)).toMatchObject({ ok: true })
    await rpc('anvil_impersonateAccount', [keeper])
    const hash = await createWalletClient({ account: keeper, transport }).sendTransaction({ chain: null, to: target, data: p.data, value: 0n })
    await client.waitForTransactionReceipt({ hash })
    await rpc('anvil_stopImpersonatingAccount', [keeper])
    await recordSubmission(store, action.id, hash, 'local-admin', [keeper])
    await recordSubmission(store, action.id, hash, 'local-admin', [keeper])
    expect((await store.entries()).filter(e => e.kind === 'human_action')).toHaveLength(1)
    const run = await runOnce([registry[0]], {}, { runner: async () => ({conditions: [], decisions: 0, automatic: 0, complete: true, evidence: {}}), store, actionClient: () => client })
    expect(run.verifications).toEqual([{ id: action.id, status: 'done' }])
    expect((await readActions(store))[0].state).toBe('done')
    expect(await client.getStorageAt({ address: target, slot: toHex(0, { size: 32 }) })).toBe(toHex(42, { size: 32 }))
  } finally {
    if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited }
    await rm(root, { recursive: true, force: true })
  }
}, 30000)
