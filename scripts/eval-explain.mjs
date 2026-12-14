#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'
const { unavailableEvalInputs } = await tsImport('../lib/agentic/source-cache.ts', import.meta.url)
const missing = await unavailableEvalInputs()
if (missing.length) { console.warn(`SKIP: ${missing.length} source cache files or private development keys missing. Run node scripts/agentic/fetch-sources.mjs for sources; development answer keys are not distributed. Eval not run.`); process.exit(0) }
const args = process.argv.slice(2)
if (!(args.length === 0 || (args.length === 2 && ['--recorded', '--bundle'].includes(args[0])))) {
  throw Error('Usage: node scripts/eval-explain.mjs [--recorded <dir> | --bundle <new scratch dir>]')
}
globalThis.fetch = async () => { throw Error('network_forbidden_in_offline_eval') }
if (args[0] === '--bundle') {
  const { buildBundles } = await tsImport('../evals/agentic/explain/inputs.ts', import.meta.url)
  console.log(JSON.stringify(await buildBundles(args[1]), null, 2))
} else {
  const { evaluate } = await tsImport('../evals/agentic/explain/evaluate.ts', import.meta.url)
  const report = await evaluate(args[0] === '--recorded' ? args[1] : undefined)
  console.log(JSON.stringify(report, null, 2))
  if (report.adversarial.accepted || report.good.acceptanceRate < 0.6) process.exitCode = 1
}
