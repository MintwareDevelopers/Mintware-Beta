import { beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registry, EntrySchema } from './registry'
import { runSkill } from './adapters'
import { rpcClient } from '../ops/state'
vi.mock('../ops/cycle', () => ({cycle: vi.fn(async () => ({decisions: [], outcomes: []}))}))
vi.mock('../ops/state', async importOriginal => ({...await importOriginal<typeof import('../ops/state')>(),rpcClient: vi.fn()}))
const base = registry.find(e => e.id === 'base-engine')!
const client = {getChainId: vi.fn(async () => 84532), getBlock: vi.fn(async () => ({number: 12n})),
  readContract: vi.fn(async () => 0n), getBalance: vi.fn(async () => 0n)}
beforeEach(() => {vi.clearAllMocks(); vi.mocked(rpcClient).mockReturnValue(client as never)})
it.each(['launched', 'pending'] as const)('%s gates the actual funding RPC path', async status => {
  const root = await mkdtemp(join(tmpdir(), 't441-'))
  try {
    const entry = status === 'launched' ? base : {...base, newMarket: {status} as const}
    const result = await runSkill(entry, 'ops', {root})
    expect(result.conditions.some(c => c.key === 'new-market-funding')).toBe(status === 'pending')
    expect(rpcClient).toHaveBeenCalledTimes(status === 'pending' ? 1 : 0)
    for (const call of Object.values(client)) expect(call).toHaveBeenCalledTimes(status === 'pending' ? 1 : 0)
    expect((result.evidence as any).funding !== undefined).toBe(status === 'pending')
  } finally {await rm(root, {recursive: true, force: true})}
})
it('requires explicit, complete launch evidence bound to the registered engine', () => {
  expect(EntrySchema.safeParse(base).success).toBe(true)
  expect(EntrySchema.safeParse({...base, newMarket: {status: 'pending'}}).success).toBe(true)
  for (const newMarket of [undefined, {status:'launched'}, {...base.newMarket, engine: '0x'+'1'.repeat(40)},
    {...base.newMarket, deployTx:'0x1234'}, {...base.newMarket, launchedAt:'2026-02-30'}])
    expect(EntrySchema.safeParse({...base,newMarket}).success).toBe(false)
})
