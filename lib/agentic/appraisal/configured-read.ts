import { currentExecution, inProcessBudget } from '../supervisor/budget'
import { rpcClient } from '../ops/state'
import type { Address } from 'viem'
import { readRwaUnit } from '@/lib/rwa/read'
import config from '@/config/agentic/operations.json'

/** The legacy verifier accepts quote trust only through env. Isolate it in a child;
 * never mutate process.env across concurrent readers. Public runs ignore ambient trust. */
export function trustEnvironment(engine: string, local = false) {
  const entry = config.find(e => e.address.toLowerCase() === engine.toLowerCase())
  if (!entry?.expectations) throw Error('engine_expectations_missing')
  const trust = entry.expectations
  const values: Record<string, string> = {
    MARKET_ENGINE_QUOTE_ASSET_84532: trust.quoteAsset,
    MARKET_ENGINE_OWNER_84532: trust.owner,
    MARKET_ENGINE_CODEHASHES_84532: '',
    MARKET_OWNED_ENGINE_CODEHASHES_84532: trust.codeHashes.join(','),
  }
  if (local) for (const key of Object.keys(values)) values[key] = process.env[key] ?? values[key]
  return {...process.env, ...values}
}
export async function configuredRwaRead(engine: Address, rpc: string, block: bigint, local: boolean): Promise<Awaited<ReturnType<typeof readRwaUnit>>> {
  if (!currentExecution()) return (await import('./configured-read-process')).configuredRwaRead(engine, rpc, block, local)
  return inProcessBudget(async () => {
    if (local) throw Error('serverless_public_reads_only')
    const client = rpcClient(84532, { primary: rpc })
    if (await client.getChainId() !== 84532) throw Error('rpc_chain_mismatch')
    const head = await client.getBlock({ blockNumber: block })
    return readRwaUnit({ ...client, getBlock: async () => head }, engine, undefined, configuredTrust(engine))
  }, 60000, 'appraisal_read_timeout')
}

/** Explicit committed trust for concurrent serverless reads; no process.env mutation. */
export function configuredTrust(engine: string) {
  const entry = config.find(e => e.address.toLowerCase() === engine.toLowerCase())
  if (!entry?.expectations) throw Error('engine_expectations_missing')
  return {expectedQuote: entry.expectations.quoteAsset, expectedOwner: entry.expectations.owner,
    allowedCodeHashes: [], allowedOwnedCodeHashes: entry.expectations.codeHashes}
}
