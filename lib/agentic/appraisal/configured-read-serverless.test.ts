import { afterEach, expect, it, vi } from 'vitest'
const { rpcClient, readRwaUnit } = vi.hoisted(() => ({rpcClient: vi.fn(), readRwaUnit: vi.fn()}))
vi.mock('../ops/state', () => ({rpcClient}))
vi.mock('@/lib/rwa/read', () => ({readRwaUnit}))
import { configuredRwaRead } from './configured-read'
import { currentExecution, inProcessBudget } from '../supervisor/budget'
import { registry } from '../supervisor/registry'
afterEach(() => {vi.unstubAllEnvs(); vi.clearAllMocks()})
it('uses committed trust and pinned block in process without mutating ambient trust', async () => {
  const entry = registry[2]
  vi.stubEnv('MARKET_ENGINE_QUOTE_ASSET_84532', 'untrusted')
  const getBlock = vi.fn(async () => ({number: 123n, timestamp: 456n}))
  rpcClient.mockReturnValue({getChainId: async () => 84532, getBlock})
  readRwaUnit.mockResolvedValue({ok: true})
  expect(await inProcessBudget(() => configuredRwaRead(entry.address as `0x${string}`, 'https://offline.invalid', 123n, false), 1000, 'outer_timeout')).toEqual({ok: true})
  expect(getBlock).toHaveBeenCalledWith({blockNumber: 123n})
  expect(readRwaUnit.mock.calls[0][3]).toEqual({expectedQuote: entry.expectations!.quoteAsset, expectedOwner: entry.expectations!.owner, allowedCodeHashes: [], allowedOwnedCodeHashes: entry.expectations!.codeHashes})
  expect(process.env.MARKET_ENGINE_QUOTE_ASSET_84532).toBe('untrusted')
})
it('inherits the remaining deadline and rejects a partial appraisal read', async () => {
  rpcClient.mockReturnValue({getChainId: async () => 84532, getBlock: async () => ({number: 123n})})
  readRwaUnit.mockImplementation(async () => new Promise((_, reject) => {
    currentExecution()!.signal.addEventListener('abort', () => reject(Error('private details')), {once: true})
  }))
  await expect(inProcessBudget(() => configuredRwaRead(registry[2].address as `0x${string}`, 'https://offline.invalid', 123n, false), 20, 'outer_timeout')).rejects.toThrow('outer_timeout')
})
