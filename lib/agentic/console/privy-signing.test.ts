import { afterEach, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { createPublicClient, encodeFunctionData, http, toHex, type PublicClient } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { PREPARED_ACTION_ABI } from '@/lib/web3/artifacts/preparedActions'
import { agenticChains } from '../chains'
import { OpsStore } from '../ops/store'
import { approveAction, readActions } from './actions'
import { privyConsoleSigner, privyWalletFor } from './privy-signing'
import type { ReviewAction } from './action-model'

const engine = agenticChains[46630].marketTrust!.engine, owner = agenticChains[46630].marketTrust!.owner
const idle = encodeFunctionData({ abi: PREPARED_ACTION_ABI, functionName: 'allocateIdle', args: [1n, 2n] })
const action = (change: object = {}, manual = false) => ({ manual, transaction: { chainId: 46630, to: engine, from: owner, data: idle, ...change } }) as unknown as ReviewAction
afterEach(() => vi.unstubAllEnvs())

it('allows only the reviewed testnet engine, its configured owner and capital functions', () => {
  expect(privyWalletFor(action())).toBe(owner.toLowerCase())
  expect(privyWalletFor(action({}, true))).toBeNull()
  expect(privyWalletFor(action({ to: owner }))).toBeNull()
  expect(privyWalletFor(action({ from: '0x9c646C48a302f4725450669f1218d3FDb3e933AD' }))).toBeNull()
  expect(privyWalletFor(action({ data: encodeFunctionData({ abi: PREPARED_ACTION_ABI, functionName: 'recenter', args: [1n] }) }))).toBeNull()
  expect(privyWalletFor(action({ data: `0xf2fde38b${'0'.repeat(64)}` }))).toBeNull()
  for (const chainId of [4663, 8453, 84532]) expect(privyWalletFor(action({ chainId }))).toBeNull()
})
it('never signs with a missing or different configured wallet', async () => {
  for (const key of ['PRIVY_APP_ID', 'PRIVY_APP_SECRET', 'GATEWAY_ORACLE_PRIVY_AUTH_KEY', 'GATEWAY_ORACLE_PRIVY_WALLET_ID']) vi.stubEnv(key, 'x')
  vi.stubEnv('GATEWAY_ORACLE_PRIVY_ADDRESS', engine)
  await expect(privyConsoleSigner(owner)).rejects.toThrow('privy_signer_unavailable')
  vi.stubEnv('GATEWAY_ORACLE_PRIVY_ADDRESS', owner); vi.stubEnv('GATEWAY_ORACLE_PRIVY_AUTH_KEY', '')
  await expect(privyConsoleSigner(owner)).rejects.toThrow('privy_signer_unavailable')
})
it('local Anvil: one approval sends once, is verified, and cannot be repeated', async context => {
  const anvil = join(homedir(), '.foundry/bin/anvil')
  if (!existsSync(anvil)) return context.skip('SKIP: Anvil absent')
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  const root = await mkdtemp(join(tmpdir(), 'approve-anvil-'))
  const child = spawn(anvil, ['--host', '127.0.0.1', '--port', String(port), '--chain-id', '31337', '--silent'], { cwd: root, stdio: 'ignore' })
  const client = createPublicClient({ transport: http(`http://127.0.0.1:${port}`, { retryCount: 0 }) }) as PublicClient
  const rpc = (method: string, params: unknown[]) => client.request({ method, params } as never)
  const signer = privateKeyToAccount(generatePrivateKey()), target = '0x0000000000000000000000000000000000005678'
  try {
    for (let i = 0; ; i++) { try { await client.getChainId(); break } catch (error) { if (i > 50) throw error; await new Promise(r => setTimeout(r, 100)) } }
    // Accept only the signer; count calls in slot 0.
    await rpc('anvil_setCode', [target, `0x3373${signer.address.slice(2)}14601d575f5ffd5b5f546001015f5500`])
    await rpc('anvil_setBalance', [signer.address, toHex(10n ** 18n)])
    const store = new OpsStore(root)
    const prepare = async (id: string, expires = 900000) => {
      await store.append({ kind: 'inbox', item: { id, scope: 'local', title: 'x', type: 'prepared', state: 'open', evidence: ['e'],
        transaction: { chainId: 31337, to: target, from: signer.address, value: 0, data: idle, reason: 'x', simulation: { ok: true, block: '1' }, snapshotBlock: '1', expiresAt: new Date(Date.now() + expires).toISOString() } } })
      return (await readActions(store)).find(a => a.itemId === id)!
    }
    const approve = (id: string, sign = async () => signer, wallet: string | null = signer.address.toLowerCase()) =>
      approveAction(store, id, 'did:privy:operator', () => client, sign as never, () => wallet, Date.now, async () => null)
    const calls = async () => Number(await client.getStorageAt({ address: target, slot: '0x0' }))
    const first = await prepare('a'.repeat(64))
    await expect(approve(first.id, undefined, null)).rejects.toThrow('privy_signing_not_allowed')
    await expect(approve(first.id, async () => privateKeyToAccount(generatePrivateKey()))).rejects.toThrow('signer_mismatch')
    expect(await calls()).toBe(0)
    const results = await Promise.allSettled([approve(first.id), approve(first.id)])
    expect(results.some(r => r.status === 'fulfilled' && r.value.status === 'done')).toBe(true)
    expect(await calls()).toBe(1)
    await expect(approve(first.id)).rejects.toThrow('action_not_pending')
    expect(await calls()).toBe(1)
    const done = (await readActions(store)).find(a => a.id === first.id)!
    expect(done.state).toBe('done')
    expect((await store.entries()).filter(e => e.kind === 'human_action').every(e => e.actor === 'did:privy:operator')).toBe(true)
    const old = await prepare('b'.repeat(64), -1)
    await expect(approve(old.id)).rejects.toThrow()
    expect(await calls()).toBe(1)
  } finally { child.kill('SIGKILL'); await rm(root, { recursive: true, force: true }) }
}, 60000)
