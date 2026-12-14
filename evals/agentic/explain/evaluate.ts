import { noticeCases } from './notice-cases'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkFaithful } from '../../../lib/agentic/journey/faithful'
import { explain, journeyFixtureProvider } from '../../../lib/agentic/journey/explain'
import { adversarial, good, orderedRecordedGood } from './cases'
import { inputs } from './inputs'
import { faithfulProbes, meaningFlips, probeField, type Probe } from './probes/claude-review-2026-12-10.mjs'
import { omissionProbes } from './probes/claude-review-2-2026-12-10.mjs'
import { qualifierAdversarial, qualifierGood } from './qualifier-cases'
import { orderAdversarial, orderGood } from './order-cases'

export async function evaluate(recordedDir?: string) {
  const assets = await inputs()
  const score = (cases: typeof good) => cases.map((item, index) => {
    const field = assets.find(asset => asset.id === item.asset)!.asset.dossier![item.field]
    const checks = checkFaithful(item.plain, item.status ?? 'stated', [field])
    return { ...item, index, accepted: checks.length === 0, checks }
  })
  const scoreProbes = (cases: Probe[]) => cases.map(item => {
    const checks = checkFaithful(item.plain, 'stated', [probeField(item.source)])
    return { ...item, accepted: checks.length === 0, checks }
  })
  const probes = scoreProbes(meaningFlips)
  const omissions = scoreProbes(omissionProbes)
  const bad = [...noticeCases, ...score(adversarial), ...probes, ...omissions, ...scoreProbes(orderAdversarial), ...scoreProbes(qualifierAdversarial)]
  const legacyGood = [
    ...score(good),
    ...scoreProbes(faithfulProbes),
    ...scoreProbes(orderGood),
    ...score(orderedRecordedGood),
  ]
  const v4Good = scoreProbes(qualifierGood)
  const faithful = [...legacyGood, ...v4Good]
  const acceptance = (items: { accepted: boolean }[]) => ({
    count: items.length, accepted: items.filter(item => item.accepted).length,
    acceptanceRate: items.filter(item => item.accepted).length / items.length,
  })
  const recorded = []
  if (recordedDir) {
    for (const input of assets) {
      const raw = JSON.parse(await readFile(join(recordedDir, `${input.id}.json`), 'utf8'))
      const result = await explain(input.asset, false, journeyFixtureProvider(raw))
      recorded.push({
        id: input.id,
        submitted: Array.isArray(raw) ? raw.length : 0,
        shownPlain: result.statements.filter(statement => !statement.fallback).length,
        rejected: result.rejected,
        fullyExtractive: result.fullyExtractive,
      })
    }
  }
  return {
    probes: {
      count: probes.length,
      accepted: probes.filter(item => item.accepted).length,
      results: probes,
    },
    omissionProbes: { count: omissions.length, accepted: omissions.filter(item => item.accepted).length, results: omissions },
    assets: assets.length,
    adversarial: {
      count: bad.length,
      accepted: bad.filter(item => item.accepted).length,
      results: bad,
    },
    good: {
      count: faithful.length,
      acceptanceRate: faithful.filter(item => item.accepted).length / faithful.length,
      groups: { unchanged: acceptance(legacyGood), qualifierControls: acceptance(v4Good) },
      falseRejections: faithful.filter(item => !item.accepted),
    },
    recorded,
    costMicrousd: 0,
    qualification: 'Deterministic guard coverage, not proof of semantic entailment. Recorded mode measures guard acceptance, not independent correctness. No model call.',
  }
}
