#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { parseArgs } from 'node:util'
import { runMartelinvest } from '../lib/agentic/demo/martelinvest-run'
import { runDemo } from '../lib/agentic/demo/run'
const { values } = parseArgs({ options: { asset: { type: 'string', default: 'paxg' }, out: { type: 'string' }, hold: { type: 'boolean' } } })
if (!['paxg', 'martelinvest'].includes(values.asset)) throw Error('Unknown demo asset')
const run = values.asset === 'martelinvest' ? runMartelinvest(process.env.BASE_SEPOLIA_RPC_URL ?? '', values.out) : runDemo(process.env.BASE_RPC_URL ?? '', values.out, values.hold ? async ({ bundleDir }) => {
  console.log(`MCP bundle ready: ${bundleDir}. Start scripts/agentic-mcp.ts --data with that directory. Press Ctrl-C to stop.`)
  await new Promise<void>(resolve => {
    const done = () => { process.off('SIGINT', done); process.off('SIGTERM', done); resolve() }
    process.once('SIGINT', done); process.once('SIGTERM', done)
  })
} : undefined)
run.then(async () => {
  if (values.asset !== 'paxg') return
  // The demo has persisted its report and stopped its owned resources before review starts.
  const review = spawn(process.execPath, ['--import', 'tsx', 'scripts/agentic-local-review.ts', '--open'], {
    stdio: 'inherit', env: process.env,
  })
  const [code] = await once(review, 'exit')
  if (code) throw Error(`Console launcher exited with ${code}`)
}).catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  // Embedded Postgres imports an exit hook that can replace exitCode with zero.
  // runDemo has already awaited teardown and report writes before rejecting.
  process.exit(1)
})
