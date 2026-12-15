import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPublicClient } from 'viem'
import { agenticChains } from './chains'
import { agentRpcTransport, rpcEndpoints } from './rpc'
import { errorClass } from './supervisor/errors'
import { inProcessBudget } from './supervisor/budget'

const primary = 'https://private.invalid/secret-api-key'
const secondary = 'https://public.invalid/'
const env = { BASE_SEPOLIA_RPC_URL: primary, AGENTIC_BASE_SEPOLIA_RPC_URLS: secondary }
const client = (options = {}) => createPublicClient({ transport: agentRpcTransport(84532, { env, ...options }), cacheTime: 0 })
const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }))
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('agent RPC endpoints', () => {
  it('orders and deduplicates configured and built-in endpoints', () => {
    expect(rpcEndpoints(agenticChains[84532], { env: {} })).toEqual(['https://base-sepolia-rpc.publicnode.com', 'https://sepolia.base.org'])
    expect(rpcEndpoints(agenticChains[84532], { env: { BASE_SEPOLIA_RPC_URL: primary } })[0]).toBe(primary)
    expect(rpcEndpoints(agenticChains[84532], { env: { ...env, AGENTIC_BASE_SEPOLIA_RPC_URLS: ` ${primary}, ${secondary}, ${secondary} ` } })).toEqual([primary, secondary])
    expect(rpcEndpoints(agenticChains[84532], { env: { BASE_SEPOLIA_RPC_URL: 'https://base-sepolia-rpc.publicnode.com/' } })).toEqual(['https://base-sepolia-rpc.publicnode.com/', 'https://sepolia.base.org'])
    expect(rpcEndpoints(agenticChains[46630], { env: {} })).toEqual([agenticChains[46630].rpcUrl])
  })
  it('rejects non-HTTPS overrides without exposing the value', () => {
    expect(() => rpcEndpoints(agenticChains[84532], { env: { AGENTIC_BASE_SEPOLIA_RPC_URLS: 'http://secret.invalid' } })).toThrow(/^agentic_rpc_override_invalid$/)
  })
  it('sanitizes malformed fork URLs before building a client', () => {
    expect(() => client({ fork: 'malformed-secret-value' })).toThrow(/^local_fork_rpc_required$/)
  })
  it('does not probe or use the tail when the primary works', async () => {
    const fetch = vi.fn(async () => ok('0x1')); vi.stubGlobal('fetch', fetch)
    expect(await client().getBlockNumber()).toBe(1n)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]).toBeDefined()
  })
  it.each([400, 401, 403, 404, 429, 500])('fails over HTTP %s with only transient retries', async status => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      seen.push(url)
      return url === primary ? new Response(primary, { status }) : ok('0x2')
    }))
    expect(await client().getBlockNumber()).toBe(2n)
    expect(seen).toEqual(status === 429 || status >= 500 ? [primary, primary, secondary] : [primary, secondary])
  })
  it('fails over network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { if (url === primary) throw new TypeError(primary); return ok('0x2') }))
    expect(await client().getBlockNumber()).toBe(2n)
  })
  it('sanitizes exhausted errors and emits no provider logs', async () => {
    const log = vi.spyOn(console, 'log'), warn = vi.spyOn(console, 'warn'), err = vi.spyOn(console, 'error')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(primary, { status: 500 })))
    const failure = await client().getBlockNumber().catch(e => e)
    expect(errorClass(failure)).toBe('rpc_all_endpoints_failed')
    expect(String(failure)).toBe('Error: rpc_all_endpoints_failed')
    expect(JSON.stringify(failure)).not.toContain('secret-api-key')
    expect(log).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled(); expect(err).not.toHaveBeenCalled()
  })
  it('keeps URLs out of viem contract error causes and metadata', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(primary, { status: 403 })))
    const failure = await client().readContract({ address: `0x${'1'.repeat(40)}`, abi: [{ type: 'function', name: 'owner', inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' }], functionName: 'owner' }).catch(e => e)
    expect(errorClass(failure)).toBe('rpc_all_endpoints_failed')
    expect(String(failure)).not.toContain(primary)
    expect(JSON.stringify(failure)).not.toContain(primary)
    expect(JSON.stringify(client().transport)).not.toContain(primary)
  })
  it.each([{ fork: 'http://127.0.0.1:8545' }, { env: { ...env, AGENTIC_LOCAL_FORK_RPC_URL: 'http://127.0.0.1:8545' } }])('never escapes a failed fork', async options => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { seen.push(url); return new Response('', { status: 500 }) }))
    await expect(client(options).getBlockNumber()).rejects.toThrow('rpc_all_endpoints_failed')
    expect(seen).toEqual(['http://127.0.0.1:8545/', 'http://127.0.0.1:8545/'])
  })
  it.each([400, 401, 404])('does not retry non-transient HTTP %s on the same endpoint', async status => {
    const fetch = vi.fn(async () => new Response(primary, { status })); vi.stubGlobal('fetch', fetch)
    await expect(client().getBlockNumber()).rejects.toThrow('rpc_all_endpoints_failed')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('does not retry semantic RPC errors and preserves revert data without provider text', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 3, message: `execution reverted ${primary}`, data: '0x12345678' } })))
    vi.stubGlobal('fetch', fetch)
    const failure = await client().request({ method: 'eth_call', params: [{ to: `0x${'1'.repeat(40)}` }, 'latest'] }).catch(e => e)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(failure)).not.toContain(primary)
    expect(failure.code).toBe(3)
    expect(failure.data).toBe('0x12345678')
  })
  it('times out each endpoint even inside a longer execution budget', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
      seen.push(url)
      if (url === secondary) return ok('0x2')
      return new Promise((_resolve, reject) => options.signal!.addEventListener('abort', () => reject(new TypeError(primary)), { once: true }))
    }))
    expect(await inProcessBudget(() => client({ timeout: 10 }).getBlockNumber(), 1000, 'skill_timeout')).toBe(2n)
    expect(seen).toEqual([primary, primary, secondary])
  })
  it('respects execution cancellation without starting another endpoint', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
      seen.push(url)
      return new Promise((_resolve, reject) => options.signal!.addEventListener('abort', () => reject(new Error(primary)), { once: true }))
    }))
    await expect(inProcessBudget(() => client().getBlockNumber(), 30, 'skill_timeout')).rejects.toThrow('skill_timeout')
    expect(seen).toEqual([primary])
  })
})

describe('log range adaptation', () => {
  it.each(['http', 'rpc'])('halves %s range rejections on the same endpoint and covers every block once', async kind => {
    const seen: [string, number, number][] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
      const { params: [filter] } = JSON.parse(options.body as string)
      const from = Number(BigInt(filter.fromBlock)), to = Number(BigInt(filter.toBlock))
      seen.push([url, from, to])
      if (to - from > 1) return kind === 'http' ? new Response('range too large', { status: 400 }) : new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'block range too large' } }))
      return ok(Array.from({ length: to - from + 1 }, (_, i) => from + i))
    }))
    const result = await client().request({ method: 'eth_getLogs', params: [{ fromBlock: '0x0', toBlock: '0x6' }] })
    expect(result).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(seen).toEqual([[primary, 0, 6], [primary, 0, 3], [primary, 0, 1], [primary, 2, 3], [primary, 4, 6], [primary, 4, 5], [primary, 6, 6]])
  })
  it('falls back only after the minimum range fails, discarding partial results', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { seen.push(url); return url === primary ? new Response('', { status: 400 }) : ok([]) }))
    expect(await client().request({ method: 'eth_getLogs', params: [{ fromBlock: '0x0', toBlock: '0x3' }] })).toEqual([])
    expect(seen).toEqual([primary, primary, primary, secondary])
  })
})
