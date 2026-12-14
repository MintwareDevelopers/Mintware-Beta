import { trustEnvironment } from '../appraisal/configured-read'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Entry } from './registry'
import type { Result, RunOptions } from './adapters'

// Computation budget starts after the worker loads; startup has a separate ceiling.
export const SERVICING_BUDGET_MS = 20000

/** Injectable runners are test-only. Production uses a killable process, not a detached promise. */
export async function withServicingBudget<T>(run: () => Promise<T>, budget: number, timeoutMessage = 'servicing_timeout'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(timeoutMessage)), budget)
    })])
  } finally { clearTimeout(timer) }
}

export async function servicingWorker(entry: Entry, options: RunOptions, budget = SERVICING_BUDGET_MS): Promise<Result> {
  return servicingProcess(['--import', 'tsx', 'scripts/agentic-servicing-worker.ts', JSON.stringify({entry:entry.id,root:options.root,redemptionWatches:options.redemptionWatches,budget, fork:entry.chainId === 84532 ? options.fork : undefined})], budget + 15000, entry.kind === 'rwa' ? trustEnvironment(entry.address, !!options.fork) : undefined)
}

/** Exposed for process-lifetime regression tests with a fixture child (no RPC). */
export async function servicingProcess(args: string[], budget: number, env?: NodeJS.ProcessEnv): Promise<Result> {
  try {
    const { stdout } = await promisify(execFile)(process.execPath,
      args,
      {env,timeout:budget,killSignal:'SIGKILL',maxBuffer:16*1024*1024})
    return JSON.parse(stdout) as Result
  } catch (error) {
    const failure = error as {killed?:boolean;code?:string;stderr?:string}
    if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('servicing_output_limit')
    if (failure.stderr?.includes('servicing_timeout')) throw Error('servicing_timeout')
    if (failure.killed) throw Error('servicing_timeout')
    const detail = failure.stderr?.split('\n').find(line => /^\w*Error:/.test(line))
    if (detail) throw Error(`servicing_worker_failed: ${detail.slice(0,500)}`)
    throw error
  }
}
