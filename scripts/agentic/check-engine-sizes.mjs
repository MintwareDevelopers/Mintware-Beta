#!/usr/bin/env node
// Run after forge build --sizes. Pin optimizer settings; stale/mismatched artifacts fail closed.
import { readFileSync } from 'node:fs'
// Preserve T10 audit headroom in each engine.
const limit = 24576 - 1500
let failed = false
for (const name of ['MintwareMarketEngine', 'MintwareOwnedPoolMarketEngine', 'MintwareOpeningMarketEngine']) {
  const artifact = JSON.parse(readFileSync(`contracts-v4/out/${name}.sol/${name}.json`, 'utf8'))
  const settings = (typeof artifact.metadata === 'string' ? JSON.parse(artifact.metadata) : artifact.metadata).settings
  if (!settings.optimizer.enabled || settings.optimizer.runs !== 200 || !settings.viaIR)
    throw Error('Expected optimizer 200 and viaIR; rebuild with repository defaults')
  const bytes = (artifact.deployedBytecode.object.replace(/^0x/, '').length) / 2
  console.log(`${name}: ${bytes} runtime bytes; ${24576 - bytes} headroom; ${bytes <= limit ? 'PASS' : 'FAIL'}`)
  failed ||= bytes > limit
}
process.exitCode = failed ? 1 : 0
