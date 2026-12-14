import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Address } from 'viem'
import type { readRwaUnit } from '@/lib/rwa/read'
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
  const {stdout} = await promisify(execFile)(process.execPath,
    ['--import','tsx','scripts/agentic-rwa-read.ts',JSON.stringify({engine,rpc,block:String(block),local})],
    {env:trustEnvironment(engine,local),timeout:60000,maxBuffer:4*1024*1024})
  return JSON.parse(stdout)
}
