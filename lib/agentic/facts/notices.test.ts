import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { decisionInputs } from '../../../evals/agentic/facts/decisions'
import { noticeCases } from '../../../evals/agentic/explain/notice-cases'
import { recordings, replayDossier } from '../demo/dossier'
import { replayMartelinvest, martelPackage } from '../demo/martelinvest'
import { fixture } from '../../../evals/agentic/journey/fixtures'
import { explain } from '../journey/explain'
import { checkNotices } from './notices'
import { reviewFactBundle } from './extract'
import { contextForAsset } from './review'

it('rejects ten contradictory notice and stale-review explanation attacks', () => {
  expect(noticeCases).toHaveLength(10)
  expect(noticeCases.filter(c => c.accepted)).toEqual([])
})
it('checks actual explanations across all twelve corpus assets and both demo fixtures', async () => {
  const decisions = JSON.parse(await readFile(`${recordings}/decisions.json`, 'utf8'))
  const corpus = await decisionInputs([`${recordings}/run-a`, `${recordings}/run-b`])
  expect(corpus).toHaveLength(11)
  const m = await replayMartelinvest()
  const martel = martelPackage(m, `0x${'1'.repeat(40)}`, `0x${'2'.repeat(40)}`, 1797000000).asset
  const base = fixture().input.asset
  const assets = [...corpus.map(input => ({
    ...base, tenantId: input.context.tenantId, assetId: input.id, version: 1,
    evidence: [...base.evidence, ...input.sources.map(source => ({
      evidenceId: source.sourceId, sourceId: source.sourceId, contentHash: source.contentHash,
      locator: source.url, observedAt: source.fetchedAt, expiresAt: new Date(Date.parse(source.fetchedAt) + 86400000).toISOString(),
      visibility: 'public' as const, review: {reviewerId:'notice-test-fixture',reviewedAt:source.fetchedAt},
    }))],
    status: 'published' as const, typedFacts: input.bundle, factDecisions: decisions.assets[input.id] ?? [],
  })), martel, (await replayDossier(1797000000)).asset]
  for (const asset of assets) {
    for (const partial of [false, true]) {
      const result = await explain(asset, false, {explain:async ({composition})=>({sections:[{heading:'Overview',items:composition!.facts.slice(0,partial ? 1 : undefined).map(f=>f.factId)}]})}, 'deposit', async()=>[])
      const shown = reviewFactBundle(asset.typedFacts!, contextForAsset(asset)).verified.filter(f=>result.statements.some(s=>s.factId===f.factId))
      expect(checkNotices(shown,[...result.disclosures,...result.statements.map(s=>s.text)]),asset.assetId).toEqual([])
      expect(result.disclosures.every(s=>/^[A-Z]/.test(s))).toBe(true)
      if (asset === martel && !partial) {
        expect(result.statements.find(s=>s.fieldIds.includes('eligibility'))?.text).toContain('provide accreditation information and complete KYC/AML can subscribe')
        expect(result.disclosures.join(' ')).not.toContain('purchase markup')
        expect(result.disclosures.join(' ')).toContain('Another version of a fact about what you own is awaiting review.')
      }
    }
  }
},120000)

it('keeps scoped notices attached and suppresses missing details supplied by another conflict side', async () => {
  const { FactSchema } = await import('./schema')
  const { renderFact, factDisclosures } = await import('./render')
  const fact = FactSchema.parse({factId:'fixed',field:'markOrNavSource',type:'price_source',status:'stated',value:{kind:'fixed_offering',appliesTo:'purchase',publisher:null,frequency:null},citations:[]})
  expect(renderFact(fact).disclosures).toEqual(factDisclosures(fact))
  expect(factDisclosures(fact)).toEqual(['For the fixed offering price, the documents do not state the price publisher.'])
  expect(checkNotices([fact], ['For the fixed offering price, the documents do not state the price frequency.'])).toHaveLength(1)
  expect(factDisclosures(fact).join(' ')).not.toContain('(fact ')
  expect(checkNotices([fact], ['Not stated in the documents: the purchase markup.', 'Not stated in the documents: the price frequency.'])).toHaveLength(2)
  const citation = {sourceId:'fixture',page:1,quote:'Fixture price terms.'}
  const conflict = FactSchema.parse({...fact,status:'conflicting',value:null,sides:[{value:{kind:'fixed_offering',appliesTo:'purchase',publisher:null,frequency:null},citations:[citation]},{value:{kind:'market',appliesTo:'purchase',publisher:'Manager',frequency:'daily',markup:'1%'},citations:[citation]}]})
  expect(factDisclosures(conflict)).toEqual([])
  const eligible = FactSchema.parse({factId:'eligible',field:'eligibility',type:'eligible_holders',status:'stated',value:{who:'verified_customers',only:false,action:'subscribe',condition:'Customers provide information supporting their accreditation status.'},citations:[]})
  expect(renderFact(eligible).text).toContain('Customers who provide accreditation information can subscribe.')
  expect(renderFact(eligible).text).not.toContain('KYC')
})
