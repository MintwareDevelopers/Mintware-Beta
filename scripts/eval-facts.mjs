#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'
const { unavailableEvalInputs } = await tsImport('../lib/agentic/source-cache.ts', import.meta.url)
const missing = await unavailableEvalInputs()
if (missing.length) { console.warn(`SKIP: ${missing.length} source cache files or private development keys missing. Run node scripts/agentic/fetch-sources.mjs for sources; development answer keys are not distributed. Eval not run.`); process.exit(0) }
const { evaluate } = await tsImport('../evals/agentic/facts/evaluate.ts', import.meta.url)
const { buildBundles } = await tsImport('../evals/agentic/facts/inputs.ts', import.meta.url)
const { evaluateExtraction, buildExtractionBundles } = await tsImport('../evals/agentic/facts/extraction.ts', import.meta.url)
const args = process.argv.slice(2)
globalThis.fetch = async () => { throw Error('Network forbidden in facts eval') }
if (args[0] === '--bundle' && args[1]) console.log(await buildExtractionBundles(args[1]))
else if (args[0] === '--composer-bundle' && args[1]) console.log(await buildBundles(args[1]))
else {
  const report = await evaluate(args[0] === '--composer-recorded' ? args[1] : undefined)
  if (args[0] === '--recorded' && (!args[1] || !args[2] || args[2].startsWith('--'))) throw Error('two_recorded_directories_required')
  const decisionPath = args.indexOf('--decisions')
  const decisions = decisionPath >= 0 ? await (await tsImport('../evals/agentic/facts/decisions.ts', import.meta.url)).evaluateDecisions([args[1], args[2]], args[decisionPath+1]) : null
  const extraction = await evaluateExtraction(args[0] === '--recorded' ? [args[1], args[2]] : undefined)
  if (args.includes('--write-report')) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile('evals/agentic/facts/report.json', JSON.stringify({ ...report, extraction, ...(decisions ? { decisions } : {}) }, null, 2) + '\n')
  }
  console.log(JSON.stringify({ badFacts: report.badFacts.count, badVerified: report.badFacts.verified,
    tolerance: report.tolerance, adversarialFraming: report.framing.count, framingAccepted: report.framing.accepted,
    decisions: decisions ? { pass:decisions.pass, structuralViolations:decisions.structuralViolations, rejectedShown:decisions.rejectedShown, mandatory:decisions.mandatory, staleNotApplied:decisions.assets.reduce((n,a)=>n+a.staleNotApplied,0) } : undefined,
    extraction: { pass: extraction.pass, contradictions: extraction.contradictions, meaningLosses: extraction.meaningLosses, extraDetails: extraction.extraDetails, unscored: extraction.unscored, mandatory: extraction.mandatory, perType: extraction.perType },
    assets: report.assets.map(({ id, facts, plain, fallback }) => ({ id, facts, plain, fallback })), costMicrousd: 0 }, null, 2))
  if (report.tolerance.accepted || (decisions ? !decisions.pass : !extraction.pass) || report.badFacts.verified || report.framing.accepted || report.assets.some(a => a.fallback || !a.plain)) process.exitCode = 1
}

const { evaluateReviewerCases } = await tsImport('../evals/agentic/reviewer-cases.ts', import.meta.url)
console.log(JSON.stringify(await evaluateReviewerCases('facts')))
