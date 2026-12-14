#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'
const { unavailableEvalInputs } = await tsImport('../lib/agentic/source-cache.ts', import.meta.url)
const missing = await unavailableEvalInputs()
if (missing.length) { console.warn(`SKIP: ${missing.length} source cache files or private development keys missing. Run node scripts/agentic/fetch-sources.mjs for sources; development answer keys are not distributed. Eval not run.`); process.exit(0) }
const args = process.argv.slice(2)
if(args.some(a=>a!=='--fork')) throw Error('Only --fork is supported; broadcasting is forbidden')
if(!args.includes('--fork')) globalThis.fetch = async () => {throw Error('Network forbidden in onboarding fixture eval')}
const {evaluateOnboarding} = await tsImport('../evals/agentic/onboarding/run.ts',import.meta.url)
console.log(JSON.stringify(await evaluateOnboarding(args.includes('--fork')),null,2))

const { evaluateReviewerCases } = await tsImport('../evals/agentic/reviewer-cases.ts', import.meta.url)
console.log(JSON.stringify(await evaluateReviewerCases('onboarding')))
