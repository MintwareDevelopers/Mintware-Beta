#!/usr/bin/env node
import { openConsole } from '../lib/agentic/demo/open-console'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile, open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { startReviewDatabase } from '../lib/agentic/local-review/database'
import { localDirectory, sessionPath, SessionSchema } from '../lib/agentic/local-review/session'
import { exportLocalReview } from '../lib/agentic/local-review/export'
import { recordingDirectory } from '../lib/agentic/local-review/data'
import { ForkUnavailable, startFork } from '../lib/agentic/demo/runtime'

const args = process.argv.slice(2)
if (args.some(a => !['--reset', '--export', '--open'].includes(a)) || args.includes('--reset') && args.includes('--export')) throw Error('Usage: node --import tsx scripts/agentic-local-review.ts [--reset | --export]')
if (process.env.NODE_ENV && process.env.NODE_ENV !== 'development') throw Error('Development only')
process.env.NODE_ENV = 'development'
process.env.AGENTIC_LOCAL_REVIEW = 'true'
process.env.AGENTIC_DOSSIER_ENABLED = 'true'
process.env.AGENTIC_CONSOLE_ENABLED = 'true'
// This launcher reads recorded fixture outputs only; it never constructs a live model provider.

async function exportDecisions(databaseUrl: string) {
  process.env.AGENTIC_LOCAL_REVIEW_DATABASE_URL = databaseUrl
  const output = await exportLocalReview()
  for (const [name, value] of [['decisions.json', output.decisions], ['review-summary.json', output.summary]] as const) {
    const target = `${recordingDirectory}/${name}`
    await writeFile(`${target}.tmp`, JSON.stringify(value, null, 2) + '\n')
    await rename(`${target}.tmp`, target)
  }
  console.log(JSON.stringify(output.summary, null, 2))
}
async function main() {
  await mkdir(localDirectory, { recursive: true, mode: 0o700 })
  const existing = await readFile(sessionPath, 'utf8').then(s => SessionSchema.parse(JSON.parse(s)), () => null)
  const alive = existing && (() => { try { process.kill(existing.pid, 0); return true } catch { return false } })()
  if (alive) {
    if (args.includes('--open')) { await openConsole(); return }
    if (!args.includes('--export')) throw Error('Local review is already running. Stop it before restarting or resetting.')
    await exportDecisions(existing.databaseUrl)
    return
  }
  // Exclusive startup lock also protects --reset from a concurrent launcher.
  const lockPath = resolve(localDirectory, 'launcher.lock')
  const lock = await open(lockPath, 'wx', 0o600).catch(() => { throw Error('Launcher lock exists. If no launcher is running, remove tmp/agentic-local-review/launcher.lock and retry.') })
  await lock.writeFile(String(process.pid)); await lock.close()
  let db: Awaited<ReturnType<typeof startReviewDatabase>> | undefined
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  let next: ChildProcess | undefined
  const controller = new AbortController()
  const interrupt = () => { controller.abort(); next?.kill('SIGTERM') }
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt)
  try {
    if (args.includes('--reset')) {
      await rm(resolve(localDirectory, 'postgres'), { recursive: true, force: true })
      await rm(resolve(localDirectory, 'password'), { force: true })
    }
    const passwordFile = resolve(localDirectory, 'password')
    let password = await readFile(passwordFile, 'utf8').catch(() => '')
    if (!password) { password = randomBytes(24).toString('hex'); await writeFile(passwordFile, password, { mode: 0o600 }) }
    if (!/^[a-f0-9]{48}$/.test(password)) throw Error('Invalid local database password file')
    const nonce = randomUUID()
    db = await startReviewDatabase(resolve(localDirectory, 'postgres'), password, nonce)
    await writeFile(sessionPath, JSON.stringify({ databaseUrl: db.databaseUrl, nonce, pid: process.pid }), { mode: 0o600 })
    process.env.AGENTIC_LOCAL_REVIEW_DATABASE_URL = db.databaseUrl
    if (args.includes('--export')) { await exportDecisions(db.databaseUrl); return }
    fork = await startFork(process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com', 70089821, controller.signal)
    console.log(`Local Base Sepolia fork: ${fork.url} (read-only session; no transactions needed for document review).`)
    console.log('Open http://localhost:3010/app/agentic/console (scoped fact review is linked from the inbox)')
    console.log('Stop with Ctrl-C; decisions persist. Export: node --import tsx scripts/agentic-local-review.ts --export')
    next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '3010'], {
      stdio: 'inherit', env: { ...process.env, NEXT_PUBLIC_PRIVY_APP_ID: '', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:9', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local-review-placeholder-not-a-key', TEAM_HARD_GATE: 'false', AGENTIC_LOCAL_FORK_URL: fork.url },
    })
    if (args.includes('--open')) void openConsole(controller.signal)
    const [code] = await once(next, 'exit')
    if (code && !controller.signal.aborted) throw Error(`Next exited with code ${code}`)
  } finally {
    controller.abort()
    next?.kill('SIGTERM')
    await rm(sessionPath, { force: true })
    try { await fork?.close() } finally { try { await db?.close() } finally { await rm(lockPath, { force: true }) } }
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt)
  }
}
main().catch(error => { console.error(error instanceof ForkUnavailable ? `not run in sandbox: ${error.message}` : error); process.exit(1) })
