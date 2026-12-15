import { BaseError, createTransport, fallback, http, type Transport } from 'viem'
import { agenticChains, assertLocalForkRpc, type AgenticChain } from './chains'

// The supervisor's deadline scope (Node AsyncLocalStorage) registers itself here, so this
// module stays importable from client pages without pulling node:async_hooks into them.
type ExecutionHooks = { current: () => { signal: AbortSignal } | undefined; check: () => void }
let hooks: ExecutionHooks = { current: () => undefined, check: () => {} }
export function registerExecutionHooks(next: ExecutionHooks) { hooks = next }
const currentExecution = () => hooks.current()
const checkDeadline = () => hooks.check()

export type RpcOptions = { env?: Record<string, string | undefined>; fork?: string; primary?: string; timeout?: number }

/** AGENTIC_BASE_SEPOLIA_RPC_URLS (etc.) replaces only the public tail. */
export function rpcEndpoints(chain: AgenticChain, options: RpcOptions = {}): string[] {
  const env = options.env ?? process.env
  const fork = options.fork || env.AGENTIC_LOCAL_FORK_RPC_URL
  if (fork || chain.kind === 'local-fork') {
    try { return [assertLocalForkRpc(fork || chain.rpcUrl)] } catch { throw Error('local_fork_rpc_required') }
  }
  const override = env[`AGENTIC_${chain.rpcEnvVar.replace(/_RPC_URL$/, '')}_RPC_URLS`]
  const tail = override === undefined
    ? [agenticChains[chain.chainId]?.rpcUrl ?? chain.rpcUrl, ...(chain.chainId === 84532 ? ['https://sepolia.base.org'] : [])]
    : override.split(',').map(value => value.trim()).filter(Boolean)
  for (const value of tail) {
    try { if (new URL(value).protocol !== 'https:') throw Error() }
    catch { throw Error('agentic_rpc_override_invalid') }
  }
  const seen = new Set<string>()
  return [env[chain.rpcEnvVar] || options.primary, ...tail].filter((v): v is string => !!v).filter(value => {
    let key: string
    try { key = new URL(value).href } catch { throw Error('agentic_rpc_endpoint_invalid') }
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// Raw viem HTTP errors contain URLs and provider bodies. Never retain them as causes.
class EndpointFailure extends BaseError {
  constructor(readonly retryable: boolean) { super('rpc_endpoint_failed'); this.name = 'EndpointFailure' }
}
function details(error: unknown) {
  const seen = new Set<unknown>()
  let status: number | undefined, code: number | undefined, data: string | undefined
  let network = false, range = false, reverted = false
  for (let e = error; e && typeof e === 'object' && !seen.has(e);) {
    seen.add(e)
    const v = e as { status?: number; code?: number; data?: unknown; name?: string; message?: string; cause?: unknown }
    status ??= v.status
    if (typeof v.code === 'number') code = v.code
    if (typeof v.data === 'string' && /^0x[0-9a-f]*$/i.test(v.data)) data ??= v.data
    network ||= ['HttpRequestError', 'TimeoutError', 'TimeoutErrorImpl', 'TypeError', 'AbortError'].includes(v.name ?? '')
    range ||= /range.*(too (large|wide)|exceed|limit)|too many (results|logs)|query returned more|block range/i.test(v.message ?? '')
    reverted ||= /revert/i.test(v.name ?? '') || /execution reverted/i.test(v.message ?? '')
    e = v.cause
  }
  return { status, code, data, network, range, reverted }
}

/** Ordered failover, no background probes, bounded requests, and no provider text in errors.
 * Any HTTP rejection advances; only 429/5xx/network failures retry the same endpoint once.
 * Splitting happens inside each endpoint so existing scan/checkpoint boundaries stay intact.
 */
export function agentRpcTransport(chain: AgenticChain | number, options: RpcOptions = {}): Transport {
  const config = typeof chain === 'number' ? agenticChains[chain] : chain
  if (!config) throw Error('unsupported_chain')
  return endpointTransport(rpcEndpoints(config, options), options.timeout)
}

/** Explicit URL compatibility for isolated fork utilities and injected readers. */
export function singleRpcTransport(url: string, timeout?: number): Transport {
  return endpointTransport([url], timeout)
}

function endpointTransport(urls: string[], timeout = 10_000): Transport {
  if (!urls.length) throw Error('agentic_rpc_override_invalid')
  const endpoints: Transport[] = urls.map(url => parameters => {
    const raw = http(url, { retryCount: 0, timeout, fetchOptions: { redirect: 'error' },
      onFetchRequest: (_request, init) => {
        const signal = currentExecution()?.signal
        return signal ? { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal } : init
      } })(parameters)
    type Request = { method: string; params?: unknown }
    async function request(args: Request, attempt = 0): Promise<unknown> {
      checkDeadline()
      try { return await raw.request(args as Parameters<typeof raw.request>[0]) }
      catch (error) {
        checkDeadline()
        const d = details(error)
        if (args.method === 'eth_getLogs' && (d.status === 400 || d.range)) {
          const [filter] = (args.params ?? []) as Record<string, unknown>[]
          if (filter && typeof filter.fromBlock === 'string' && typeof filter.toBlock === 'string' && /^0x[0-9a-f]+$/i.test(filter.fromBlock) && /^0x[0-9a-f]+$/i.test(filter.toBlock)) {
            const from = BigInt(filter.fromBlock), to = BigInt(filter.toBlock)
            if (from < to) {
              const mid = (from + to) / 2n
              const left = await request({ ...args, params: [{ ...filter, toBlock: `0x${mid.toString(16)}` }] }) as unknown[]
              const right = await request({ ...args, params: [{ ...filter, fromBlock: `0x${(mid + 1n).toString(16)}` }] }) as unknown[]
              return [...left, ...right]
            }
          }
          throw new EndpointFailure(false)
        }
        const retryable = d.status === 429 || (d.status !== undefined && d.status >= 500 && d.status <= 599) || (d.status === undefined && d.network)
        if (retryable && attempt === 0) return request(args, 1)
        // Any HTTP-level rejection (401 bad key, 403, 404, 413...) moves to the next endpoint;
        // JSON-RPC errors (no HTTP status) are real answers and are not retried elsewhere.
        if (retryable || d.status !== undefined) throw new EndpointFailure(retryable)
        // Preserve RPC codes and hex revert data for viem decoding, but discard arbitrary text.
        throw Object.assign(new BaseError(d.reverted ? 'execution reverted' : 'rpc_request_failed'), { code: d.code, data: d.data })
      }
    }
    return createTransport({ key: 'agent-endpoint', name: 'Agent endpoint', type: 'agent-endpoint', retryCount: 0, request: request as typeof raw.request })
  })
  const transport = fallback(endpoints, { rank: false, retryCount: 0, shouldThrow: error => !(error instanceof EndpointFailure) })
  return parameters => {
    const result = transport(parameters)
    return { ...result, request: async (args, requestOptions) => {
      try { return await result.request(args, requestOptions) }
      catch (error) {
        if (error instanceof EndpointFailure) throw Error('rpc_all_endpoints_failed')
        throw error
      }
    } }
  }
}
