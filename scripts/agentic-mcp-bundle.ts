#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { buildBundle } from '../lib/agentic/mcp/build'
const { values } = parseArgs({ options: { out: { type: 'string', default: 'tmp/agentic-demo/mcp' } } })
buildBundle(values.out!).then(bundle => console.log(`Wrote fixture bundle: ${bundle.assets.length} published asset(s), ${bundle.recordedDocuments?.length} recorded document sets.`))
  .catch(() => { console.error('Bundle build failed; no live provider was used.'); process.exit(1) })
