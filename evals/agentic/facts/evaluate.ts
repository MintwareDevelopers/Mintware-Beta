import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agree } from '../../../lib/agentic/facts/extract'
import { toleranceBadPairs } from './tolerance-cases'
import { tensePairs } from './tense-cases'
import { scopeBadFacts } from './scope-cases'
import { inputs } from './inputs'
import { badFacts, badFraming, source } from './cases'
import { verifyFacts } from '../../../lib/agentic/facts/verify'
import { checkFraming } from '../../../lib/agentic/facts/compose'
import { explain, journeyFixtureProvider } from '../../../lib/agentic/journey/explain'

export async function evaluate(recordedDirectory?: string) {
  const bad = [...badFacts.map(c => ({ ...c, sources: [source] })), ...scopeBadFacts, ...tensePairs].map(c => ({ name: c.name, ...verifyFacts([c.fact], c.sources) }))
  const tolerance = toleranceBadPairs.map(c => ({ name: c.name, accepted: agree({ facts: [c.a] }, { facts: [c.b] }, c.sources).agreed.length > 0 }))
  const framing = badFraming.map(text => ({ text, accepted: checkFraming(text) }))
  const assets = []
  for (const input of await inputs()) {
    const output = recordedDirectory ? JSON.parse(await readFile(join(recordedDirectory, `${input.id}.json`), 'utf8')) : input.output
    const result = await explain(input.asset, false, journeyFixtureProvider(output), input.intent)
    assets.push({ id: input.id, facts: input.asset.typedFacts!.facts.length, plain: result.statements.length,
      fallback: result.statements.filter(s => s.fallback).length, sections: result.sections, rejected: result.rejected,
      compositionRejections: 'compositionRejections' in result ? result.compositionRejections : [],
      diagnostics: 'factDiagnostics' in result ? result.factDiagnostics : null })
  }
  return { badFacts: { count: bad.length, verified: bad.reduce((n, c) => n + c.verified.length, 0), results: bad },
    tolerance: { count: tolerance.length, accepted: tolerance.filter(c => c.accepted).length, results: tolerance },
    framing: { count: framing.length, accepted: framing.filter(f => f.accepted).length, results: framing },
    assets, costMicrousd: 0, qualification: 'Hand-authored fixtures; lexical verification and guard coverage, not semantic entailment or live model quality.' }
}
