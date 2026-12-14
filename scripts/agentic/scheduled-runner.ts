import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { runnerSummary } from './runner-summary'

const exec = promisify(execFile)
export const unavailable = 'store unavailable: hosted journal not configured'

async function supervisor(args: string[], env: NodeJS.ProcessEnv): Promise<unknown> {
  // Both streams are piped, including errors from imports, RPCs and workers. Never inherit stdio.
  const { stdout } = await exec(process.execPath,
    ['--import', 'tsx', 'scripts/agentic-supervisor.ts', ...args],
    { env, timeout: 8 * 60_000, maxBuffer: 16 * 1024 * 1024 })
  return JSON.parse(stdout)
}

export async function scheduledRun(
  env: NodeJS.ProcessEnv,
  invoke = supervisor,
): Promise<{ line: string; code: number }> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY?.trim() || !env.NEXT_PUBLIC_SUPABASE_URL?.trim())
    return { line: unavailable, code: 0 }
  try {
    const run = await invoke(['--once', '--refresh', '--store', 'supabase'], env)
    const report = await invoke(['--report', '--store', 'supabase'], env)
    return { line: runnerSummary(run, report), code: 0 }
  } catch {
    // Exceptions can contain credentials, inbox contents, RPC parameters or child output.
    return { line: 'supervisor unavailable: run or hosted report failed', code: 1 }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await scheduledRun(process.env)
  process.stdout.write(`${result.line}\n`)
  process.exitCode = result.code
}
