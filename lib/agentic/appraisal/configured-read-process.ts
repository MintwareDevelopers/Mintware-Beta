import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Address } from 'viem'
import type { readRwaUnit } from '@/lib/rwa/read'
import { errorClass } from '../supervisor/errors'
import { trustEnvironment } from './configured-read'
export async function configuredRwaRead(engine: Address, rpc: string, block: bigint, local: boolean): Promise<Awaited<ReturnType<typeof readRwaUnit>>> {
  try {
    const {stdout} = await promisify(execFile)(process.execPath,
      ['--import','tsx','scripts/agentic-rwa-read.ts',JSON.stringify({engine,rpc,block:String(block),local})],
      {env:trustEnvironment(engine,local),timeout:60000,maxBuffer:4*1024*1024})
    return JSON.parse(stdout)
  } catch (error) {
    // execFile errors include argv (and therefore the configured RPC URL).
    const stderr = (error as { stderr?: unknown })?.stderr
    const label = typeof stderr === 'string' ? errorClass(Error(stderr.trim())) : errorClass(error)
    throw Error(label)
  }
}
