import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { createPublicClient, http } from 'viem'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import { assertLocalForkRpc, chainIds } from '../chains'
import { impacts, type StoredFinding } from '../monitor/checks'
import type { MonitorContext, readMonitor } from '../monitor/read'

export const json = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2)
export const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
export const forge = `${homedir()}/.foundry/bin/forge`
export async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = (server.address() as { port: number }).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
  try {
    await exited
  } finally {
    clearTimeout(timer)
  }
}
export class ForkUnavailable extends Error {}
export async function startFork(rpc: string, block: number, signal?: AbortSignal) {
  let port: number
  try {
    port = await freePort()
  } catch (e) {
    throw new ForkUnavailable(`not run in sandbox: local listen unavailable: ${e}`)
  }
  const url = assertLocalForkRpc(`http://127.0.0.1:${port}`)
  const transport = http(url, { retryCount: 0, timeout: 3000, fetchOptions: { redirect: 'error' } })
  const client = createPublicClient({ transport, cacheTime: 0, pollingInterval: 50 })
  const child = spawn(
    `${homedir()}/.foundry/bin/anvil`,
    [
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--fork-url',
      rpc,
      '--fork-block-number',
      String(block),
      '--chain-id',
      String(chainIds.localFork),
      '--silent',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], signal }
  )
  // Last resort for dependency exit hooks or synchronous parent exit: never leave our child alive.
  const killOnExit = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  process.once('exit', killOnExit)
  const close = async () => {
    try {
      await stop(child)
    } finally {
      process.off('exit', killOnExit)
    }
  }
  let output = ''
  let failed = false
  child.stderr.on('data', (b) => {
    output = (output + b).slice(-2000)
  })
  child.on('error', () => {
    failed = true
  })
  try {
    for (let i = 0; i < 40; i++) {
      if (failed || child.exitCode !== null) break
      try {
        if (
          (await client.getChainId()) === chainIds.localFork &&
          (await client.getBlockNumber()) === BigInt(block) &&
          !failed &&
          child.exitCode === null
        )
          return { client, transport, url, pid: child.pid, close }
      } catch {
        /* Startup only. */
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new ForkUnavailable(
      `fork unavailable (anvil could not start against this RPC; try BASE_RPC_URL=https://base-rpc.publicnode.com); ${output.replaceAll(
        rpc,
        '[fork RPC]'
      )}`
    )
  } catch (error) {
    await close()
    throw error
  }
}
export async function compile() {
  await promisify(execFile)(
    forge,
    [
      'build',
      '--offline',
      '--ast',
      '--force',
      'contracts-v4/src/vaults/MintwareMarketEngineCore.sol',
      'contracts-v4/test/fork/AgenticPaxgBaseLaunch.t.sol',
      'contracts-v4/test/fork/AgenticJourneySwap.sol',
    ],
    { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }
  )
}
export async function database(tenant: string) {
  const port = await freePort()
  const directory = await mkdtemp(join(tmpdir(), 'mw-demo-pg-'))
  const server = new EmbeddedPostgres({
    databaseDir: directory,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    initdbFlags: ['--locale=C', '--encoding=UTF8'],
    onLog: () => {},
  })
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'postgres',
    database: 'postgres',
  })
  const close = async () => {
    try {
      await client.end()
    } finally {
      try {
        await server.stop()
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  }
  try {
    await server.initialise()
    await server.start()
    await client.connect()
    await client.query(
      'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;'
    )
    for (const name of [
      '20260818000001_org_tenancy.sql',
      '20261209211232_agentic_asset_storage.sql',
      '20261210131632_agentic_tasks_approvals.sql',
      '20261211160000_agentic_monitor.sql',
    ]) {
      await client.query(await readFile(`supabase/migrations/${name}`, 'utf8'))
    }
    await client.query(
      "INSERT INTO public.orgs(id,owner_wallet,name,slug) VALUES ($1,$2,'Local demo','local-demo')",
      [tenant, `0x${'a'.repeat(40)}`]
    )
    await client.query('SET ROLE service_role')
    const context = async (): Promise<MonitorContext> =>
      (
        await client.query('SELECT public.agentic_monitor_worker($1,$2) AS v', [
          tenant,
          chainIds.localFork,
        ])
      ).rows[0].v
    return {
      close,
      context,
      databaseUrl: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`,
      record: async (run: Awaited<ReturnType<typeof readMonitor>>): Promise<StoredFinding[]> =>
        (
          await client.query('SELECT public.agentic_monitor_worker($1,$2,$3) AS v', [
            tenant,
            chainIds.localFork,
            run,
          ])
        ).rows[0].v,
      impact: async (scope: Parameters<typeof impacts>[1], since?: number) =>
        impacts((await context()).findings, scope, since),
    }
  } catch (e) {
    await close().catch(() => {})
    throw Error(`Embedded Postgres unavailable; no fallback: ${e}`)
  }
}
