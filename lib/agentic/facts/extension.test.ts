import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { candidate } from '../../../evals/agentic/facts/tense-cases'
import { extractionInputs } from '../../../evals/agentic/facts/extraction'
import { FactBundleSchema, FactSchema } from './schema'
import { verifyFacts } from './verify'
import { covers, agree, extractFacts, factFixtureProvider } from './extract'
import { renderFact } from './render'
import { buildQueue, validateDecision, isReviewable } from './review'
import { prepareFactSources } from './chrome'
import { snapshotText } from './spans'
import { factsFieldReference, FACTS_PROMPT_VERSION } from '../prompts/facts'

const residency = { who: 'residents_of', region: 'EEA', only: true, action: 'invest' }
const jurisdiction = { role: 'issuer', basis: 'regulated_in', subject: 'Example Fund', place: 'Luxembourg' }
const price = { kind: 'market', publisher: 'Swiss gold market', frequency: 'at the time of purchase', appliesTo: 'purchase', markup: '25 bps' }
const route = { via: 'issuer', who: null, only: false, payoutAsset: 'gold', deliveryLocation: 'Switzerland' }
const bad = [
  ...[{only:false}, {region:undefined}, {region:'Europe'}, {action:'hold'}, {who:'anyone'}, {who:'institutions'}].map(patch => candidate('residency '+JSON.stringify(patch), 'It requires investors to be residents of the EEA.', 'eligible_holders', {...residency,...patch})),
  ...['domiciled_in','incorporated_in','governing_law'].map(basis => candidate('unsupported '+basis, 'Example Fund is regulated under the jurisdiction of Luxembourg.', 'jurisdiction', {...jurisdiction,basis})),
  ...[{basis:undefined},{subject:undefined},{subject:'Other Fund'},{place:'Canada'}].map(patch => candidate('jurisdiction '+JSON.stringify(patch), 'Example Fund is regulated under the jurisdiction of Luxembourg.', 'jurisdiction', {...jurisdiction,...patch})),
  ...['Switzerland','sold on a market','acting reasonably'].map(payoutAsset => candidate('payout '+payoutAsset, `The issuer redeems tokens in ${payoutAsset} under these terms.`, 'redemption_route', {...route,payoutAsset,deliveryLocation:undefined})),
  ...['25 bps','plus a fee','Swiss gold market'].map(frequency => candidate('frequency '+frequency, `The cost to purchase from the Swiss gold market includes ${frequency}.`, 'price_source', {...price,frequency,markup:undefined})),
  candidate('purchase is not valuation','The cost to purchase gold in the Swiss gold market is quoted at the time of purchase plus 25 bps.','price_source',{...price,appliesTo:'valuation'}),
  candidate('missing price purpose','The market price is published daily for this token.','price_source',{kind:'market',publisher:null,frequency:'daily'}),
  candidate('basis absent in quote','Example Fund offers investments from Luxembourg to customers.','jurisdiction',jurisdiction),
  candidate('marketing is not eligibility','Open distribution is broadening investor access to FAST.','eligible_holders',{who:'anyone',only:false,action:'hold'}),
  candidate('standard is not allowlist','FAST is structured using ERC-3643 smart contracts, ensuring regulatory compliance and operational flexibility at the token level.','issuer_powers',{power:'allowlist',present:true}),
]
it.each(bad)('rejects or holds $name, including identical two-run proposals', ({fact,sources}) => {
  expect(verifyFacts([fact],sources).verified).toEqual([])
  expect(agree({facts:[fact]},{facts:[fact]},sources).agreed).toEqual([])
})
it('renders required residency as a limiting investment rule', () => {
  const {fact,sources} = candidate('valid','It requires investors to be residents of the EEA.','eligible_holders',residency)
  const result=verifyFacts([fact],sources)
  expect(result.verified).toHaveLength(1)
  expect(renderFact(result.verified[0]).text).toBe('Only residents of the EEA can invest.')
})
it.each([
  ['regulated_in','regulated under the jurisdiction of'], ['domiciled_in','domiciled in'],
  ['incorporated_in','incorporated in'], ['governing_law','governed by the law of'],
])('accepts supported %s without confusing coverage', (basis, wording) => {
  const {fact,sources}=candidate('basis',`Example Fund, the issuer, is ${wording} Luxembourg.`, 'jurisdiction',{...jurisdiction,basis})
  fact.field='jurisdiction'
  const result=verifyFacts([fact],sources)
  expect(result.verified).toHaveLength(1)
  expect(covers(result.verified[0],{type:'jurisdiction',field:'jurisdiction'})).toBe(['domiciled_in','incorporated_in'].includes(basis))
})
it('separates payout from delivery and purchase cost from valuation coverage', () => {
  const redemption=candidate('delivery','The issuer redeems tokens in gold delivered in Switzerland.','redemption_route',route)
  expect(verifyFacts([redemption.fact],redemption.sources).verified).toHaveLength(1)
  expect(renderFact(FactSchema.parse(redemption.fact)).text).toContain('Redemption pays out in gold, delivered in Switzerland.')
  const purchase=candidate('price','The cost to purchase gold in the Swiss gold market is quoted at the time of purchase plus 25 bps.','price_source',price)
  purchase.fact.field='markOrNavSource'
  const parsed=FactSchema.parse(purchase.fact)
  expect(covers(parsed,{type:'price_source',field:'markOrNavSource'})).toBe(false)
  expect(renderFact(parsed).text).toBe('When buying from the issuer, the cost is Swiss gold market plus “25 bps” (as stated in the documents).')
})
it.each(['USD','Switzerland'])('parses old v2 payout %s without treating a place as an asset', payout => {
  const {fact,sources}=candidate('legacy',`The issuer redeems tokens in ${payout} under these terms.`, 'redemption_route',{via:'issuer',who:null,only:false,payout})
  const bundle=FactBundleSchema.parse({schemaVersion:2,facts:[fact],sources})
  expect(bundle.facts[0].value).toHaveProperty('payoutAsset',payout==='USD'?'USD':null)
  const result=verifyFacts(bundle.facts,sources)
  if(payout==='Switzerland')expect(result.needsReview[0].reason).toBe('legacy_payout_unclear')
  else expect(result.verified).toHaveLength(1)
})
it('requires current fields in v3 while retaining v2 parsing', () => {
  for(const [type,value] of [['price_source',{kind:'market',publisher:null,frequency:null}],['jurisdiction',{place:'Canada'}],['redemption_route',{via:'issuer',who:null,payout:null,only:false}]] as const){
    const {fact,sources}=candidate('legacy','The issuer is based in Canada under these terms.',type,value)
    expect(FactBundleSchema.safeParse({schemaVersion:2,facts:[fact],sources}).success).toBe(true)
    expect(FactBundleSchema.safeParse({schemaVersion:3,facts:[fact],sources}).success).toBe(false)
  }
  expect(FACTS_PROMPT_VERSION).toBe('facts-extract-v6')
  expect(factsFieldReference.length).toBeLessThanOrEqual(8000)
})
it('marks repeated same-site spans without changing text or marking cross-site copies', () => {
  const first=candidate('chrome','Shared navigation provides information about ERC-3643 tokens.\nUnique issuer body.','issuer_powers',{power:'allowlist',present:true}).sources[0]
  const sources=prepareFactSources([first,{...first,sourceId:'peer',url:'https://example.org/other',sections:[{page:1,text:'Shared navigation provides information about ERC-3643 tokens.\nOther body.'}]}])
  expect(sources.every(s=>s.chrome?.length)).toBe(true)
  expect(snapshotText(sources[0])).toBe(snapshotText(first))
  expect(prepareFactSources([first,{...first,sourceId:'external',url:'https://other.org/terms'}])[0].chrome).toBeUndefined()
})
it('never approves FAST/MMMEUR navigation, even with edited enums or an added fact', async () => {
  const inputs=await extractionInputs()
  for(const id of ['fast','mmmeur']){
    const input=inputs.find(i=>i.id===id)!
    const source=input.sources[0]
    const quote='How It Works\nResources ERC-3643ERC-3643 Overview\nERC3643 Association\nDINO Distribution Network'
    const fact=FactSchema.parse({factId:'nav',type:'issuer_powers',field:'transferRestrictions',status:'stated',value:{power:'allowlist',present:true},citations:[{sourceId:source.sourceId,page:1,quote}]})
    expect(verifyFacts([fact],input.sources).dropped[0].reason).toBe('site_chrome')
    expect(isReviewable('site_chrome')).toBe(false)
    const bundle={facts:[fact],sources:input.sources},context={tenantId:'00000000-0000-4000-8000-000000000001',assetId:id,version:1}
    const queue=buildQueue(bundle,context),item=queue.find(q=>q.runA.length)!
    expect(item.runA[0].blocked).toBe('site_chrome')
    for(const decision of ['approve','edit'])expect(()=>validateDecision(bundle,context,{fingerprint:item.fingerprint,decision,reason:'Test override',...(decision==='edit'?{value:fact}:{})})).toThrow('site_chrome')
    const missing=queue.find(q=>q.missing?.type==='issuer_powers')!
    expect(()=>validateDecision(bundle,context,{fingerprint:missing.fingerprint,decision:'add',value:fact,reason:'Test addition'})).toThrow('site_chrome')
  }
},15000)
it('nulls unclear payout and frequency values in held reviewer candidates', () => {
  const payout=candidate('unclear','The issuer redeems tokens in Switzerland under these terms.','redemption_route',{...route,payoutAsset:'Switzerland'})
  const frequency=candidate('unclear','The market price includes a fee under these terms.','price_source',{kind:'market',publisher:null,frequency:'a fee',appliesTo:'valuation'})
  expect(verifyFacts([payout.fact],payout.sources).needsReview[0].fact).toMatchObject({value:{payoutAsset:null}})
  expect(verifyFacts([frequency.fact],frequency.sources).needsReview[0].fact).toMatchObject({value:{frequency:null}})
})
it('keeps source preparation idempotent and never treats a purchase fact as valuation coverage', () => {
  const first=candidate('chrome','Shared navigation provides information about ERC-3643 tokens.','issuer_powers',{power:'allowlist',present:true}).sources[0]
  const prepared=prepareFactSources([first,{...first,sourceId:'peer',url:'https://example.org/other'}])
  expect(prepareFactSources(prepared)).toEqual(prepared)
  const purchase=candidate('purchase','The cost to purchase gold in the Swiss gold market is quoted at the time of purchase plus 25 bps.','price_source',price)
  purchase.fact.field='markOrNavSource'
  const bundle={facts:[FactSchema.parse(purchase.fact)],sources:purchase.sources},context={tenantId:'00000000-0000-4000-8000-000000000001',assetId:'purchase',version:1}
  const queue=buildQueue(bundle,context),missing=queue.find(q=>q.missing?.type==='price_source'&&!q.missing.supplemental)!
  expect(()=>validateDecision(bundle,context,{fingerprint:missing.fingerprint,decision:'add',value:purchase.fact,reason:'Try to satisfy valuation.'})).toThrow('wrong_mandatory_item')
})
it('persists new review diagnostics using the existing database reason categories', () => {
  const c=candidate('legacy','The market price is published daily under these terms.','price_source',{kind:'market',publisher:null,frequency:'daily'})
  const bundle={facts:[FactSchema.parse(c.fact)],sources:c.sources},context={tenantId:'00000000-0000-4000-8000-000000000001',assetId:'legacy',version:1}
  const item=buildQueue(bundle,context).find(q=>q.runA.length)!
  const decision=validateDecision(bundle,context,{fingerprint:item.fingerprint,decision:'edit',value:{...c.fact,value:{...c.fact.value,appliesTo:'valuation'}},reason:'Confirmed valuation purpose.'})
  expect(decision.reasonCode).toBe('review_scope:review_price_appliesTo_missing')
})

it.each([
  'It does not require investors to be residents of the EEA.',
  'Only non-residents of the EEA can invest in this fund.',
  'It requires investors not to be residents of the EEA.',
])('holds negated residency: %s', quote => {
  const {fact,sources}=candidate('negative',quote,'eligible_holders',residency)
  expect(verifyFacts([fact],sources).verified).toEqual([])
  expect(verifyFacts([fact],sources).needsReview[0].reason).toBe('review_polarity')
})
it('holds a negated jurisdiction basis', () => {
  const {fact,sources}=candidate('negative','Example Fund is not regulated under the jurisdiction of Luxembourg.','jurisdiction',{...jurisdiction,role:'other'})
  expect(verifyFacts([fact],sources).needsReview[0].reason).toBe('review_polarity')
})

it('keeps legacy domicile readable but requires jurisdiction facts from v4 extractions', async () => {
  const {fact,sources}=candidate('legacy-party','The issuer is Example Trust, based in Canada, under these terms.','party',{role:'issuer',name:'Example Trust',domicile:'Canada'})
  expect(verifyFacts([fact],sources).verified).toHaveLength(1)
  expect(renderFact(FactSchema.parse(fact)).text).toContain('based in Canada')
  const provider=factFixtureProvider({facts:[fact]})
  const result=await extractFacts(sources,[provider,provider])
  expect(result.agreed).toEqual([])
  expect(result.needsReview.some(d=>d.reason==='review_scope_legacy_fields')).toBe(true)
  expect(result.bundle.schemaVersion).toBe(3)
})
