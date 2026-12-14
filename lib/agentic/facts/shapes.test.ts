import { expect, it } from 'vitest'
import { shortPayout, shortFrequency, methodPhrase } from './shapes'
import { renderFact } from './render'
import { FactSchema } from './schema'
import { candidate } from '../../../evals/agentic/facts/tense-cases'
import { verifyFacts } from './verify'
import { buildQueue, validateDecision } from './review'

it.each(['USD', 'USDC', 'PAXG', 'US dollars', 'Allocated Gold', 'gold bars', 'euros'])('accepts short payout %s', s => expect(shortPayout(s)).toBe(true))
it.each(['Switzerland', 'acting reasonably', 'USD via bank wire to non-US bank accounts', 'sold on the Secondary Market'])('quotes unclear payout %s and requires an edit before approval', payout => {
  expect(shortPayout(payout)).toBe(false)
  const {fact,sources}=candidate('payout',`The issuer offers redemption to verified customers with payout ${payout}.`,'redemption_route',{via:'issuer',who:null,only:false,payout})
  expect(verifyFacts([fact],sources).needsReview[0].reason).toBe('legacy_payout_unclear')
  const parsed=FactSchema.parse(fact),text=renderFact(parsed).text
  expect(text).not.toContain('not stated')
  expect(text).toContain(`Payout wording stated in the documents: “${payout}”.`)
  const bundle={facts:[parsed],sources},context={tenantId:'00000000-0000-4000-8000-000000000001',assetId:'shape',version:1}
  const item=buildQueue(bundle,context).find(i=>i.runA.length)!
  expect(()=>validateDecision(bundle,context,{fingerprint:item.fingerprint,decision:'approve'})).toThrow('legacy_payout_unclear')
  expect(()=>validateDecision(bundle,context,{fingerprint:item.fingerprint,decision:'reject',reason:'Not an asset.'})).not.toThrow()
  expect(()=>validateDecision(bundle,context,{fingerprint:item.fingerprint,decision:'edit',reason:'Unclear asset.',value:{...parsed,value:{...parsed.value,payout:null,payoutAsset:null}}})).not.toThrow()
})
it.each(['daily','weekly','monthly','real-time','24/7'])('accepts short frequency %s', s => expect(shortFrequency(s)).toBe(true))
it('quotes a frequency clause, conditions and non-method scope without splicing them', () => {
  const frequency='at the time of purchase plus a fee',condition='acting reasonably; with due care'
  const {fact,sources}=candidate('frequency',`Market pricing applies at the time of purchase plus a fee, acting reasonably; with due care.`,'price_source',{appliesTo:'valuation',kind:'market',publisher:null,frequency,condition})
  expect(verifyFacts([fact],sources).needsReview[0].reason).toBe('review_scope_frequency_unclear')
  const text=renderFact(FactSchema.parse(fact)).text
  expect(text).not.toContain('Frequency: Not clearly stated.')
  expect(text).toContain(`Frequency wording stated in the documents: “${frequency}”.`)
  expect(text).toContain(`Condition stated in the documents: “${condition}”.`)
  expect(methodPhrase('through the website')).toBe(true)
  expect(methodPhrase('for holders who satisfy the requirements')).toBe(false)
  const scoped=candidate('scope','The minimum to redeem is 10 tokens for holders who satisfy the requirements.','minimum',{action:'redeem',amount:'10',unit:'tokens',bound:'min',appliesTo:'for holders who satisfy the requirements'})
  expect(renderFact(FactSchema.parse(scoped.fact)).text).toBe('For “for holders who satisfy the requirements” (as stated in the documents), the minimum to redeem is 10 tokens.')
})
