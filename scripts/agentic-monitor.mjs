#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { tsImport } from 'tsx/esm/api'
const { values } = parseArgs({ options: { chain: { type: 'string' }, once: { type: 'boolean' }, record: { type: 'boolean' } } })
const chain = Number(values.chain)
if (!Number.isSafeInteger(chain) || chain <= 0) throw Error('--chain <id> required')
const { runMonitor } = await tsImport('../lib/agentic/monitor/run.ts', import.meta.url)
// One shot by default too: no implicit daemon or scheduler.
console.log(JSON.stringify(await runMonitor(chain, !!values.record), null, 2))
