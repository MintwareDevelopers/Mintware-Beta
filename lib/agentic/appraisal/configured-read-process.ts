import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Address } from 'viem'
import type { readRwaUnit } from '@/lib/rwa/read'
import { trustEnvironment } from './configured-read'
export async function configuredRwaRead(engine: Address, rpc: string, block: bigint, local: boolean): Promise<Awaited<ReturnType<typeof readRwaUnit>>> {
  const {stdout} = await promisify(execFile)(process.execPath,
    ['--import','tsx','scripts/agentic-rwa-read.ts',JSON.stringify({engine,rpc,block:String(block),local})],
    {env:trustEnvironment(engine,local),timeout:60000,maxBuffer:4*1024*1024})
  return JSON.parse(stdout)
}
