import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { candidate } from '../../../evals/agentic/facts/tense-cases'
import { extractionInputs, evaluateExtraction } from '../../../evals/agentic/facts/extraction'
import { FactSchema, FactBundleSchema } from './schema'
import { verifyFacts } from './verify'
import { agree, covers } from './extract'
import { renderFact } from './render'
import { buildQueue, validateDecision } from './review'

const item = { type: 'jurisdiction', field: 'jurisdiction' } as const
const jurisdiction = (role?: string, quote = 'Example is a London-based investment manager.') => {
  const c = candidate('role', quote, 'jurisdiction', { subject: 'Example', place: 'London', basis: 'domiciled_in', ...(role ? { role } : {}) })
  c.fact.field = 'jurisdiction'
  return c
}
const context = { tenantId: '00000000-0000-4000-8000-000000000001', assetId: 'example', version: 1 }

it.each(['manager', 'custodian', 'administrator', 'transfer_agent', 'sponsor', 'other'])('never counts %s as issuer jurisdiction', role => {
  const { fact, sources } = jurisdiction(role, `Example is a London-based institutional investment ${role.replaceAll('_', ' ')}.`)
  const result = verifyFacts([fact], sources)
  expect(result.verified).toHaveLength(1)
  expect(covers(result.verified[0], item)).toBe(false)
  expect(renderFact(result.verified[0]).text).toContain('is based in London.')
  expect(renderFact(result.verified[0]).text).not.toContain('domiciled')
  expect(renderFact(result.verified[0]).text).toMatchSnapshot()
  const bundle = { facts: [FactSchema.parse(fact)], sources }
  const missing = buildQueue(bundle, context).find(row => row.missing?.type === 'jurisdiction')!
  expect(() => validateDecision(bundle, context, { fingerprint: missing.fingerprint, decision: 'add', value: FactSchema.parse(fact), reason: 'Wrong role.' })).toThrow('wrong_mandatory_item')
})

it('holds an unsupported issuer role even with enum confirmation and blocks approval', () => {
  const { fact, sources } = jurisdiction('issuer')
  expect(verifyFacts([fact], sources, ['tense']).needsReview[0].reason).toBe('jurisdiction_role_unsupported')
  expect(agree({ facts: [fact] }, { facts: [fact] }, sources).agreed).toEqual([])
  const bundle = { facts: [FactSchema.parse(fact)], sources }
  const row = buildQueue(bundle, context).find(row => row.reason === 'jurisdiction_role_unsupported')!
  expect(() => validateDecision(bundle, context, { fingerprint: row.fingerprint, decision: 'approve' })).toThrow('jurisdiction_role_unsupported')
  expect(() => validateDecision(bundle, context, { fingerprint: row.fingerprint, decision: 'edit', value: FactSchema.parse({ ...fact, value: { ...fact.value, role: 'manager' } }), reason: 'The quote identifies a manager.' })).not.toThrow()
})

it.each([undefined, 'issuer'])('uses a verified same-subject issuer party for role %s', role => {
  const { fact, sources } = jurisdiction(role, 'Example is based in London under these terms. Example is the issuer of these tokens.')
  fact.citations[0].quote = 'Example is based in London under these terms.'
  const party = FactSchema.parse({ ...fact, factId: 'issuer', type: 'party', field: 'issuer', value: { role: 'issuer', name: 'Example' }, citations: [{ ...fact.citations[0], quote: 'Example is the issuer of these tokens.' }] })
  const result = verifyFacts([fact, party], sources)
  expect(result.verified).toHaveLength(2)
  expect(covers(result.verified[0], item)).toBe(true)
  const invalid = { ...party, citations: [{ ...party.citations[0], quote: 'An invented issuer quote.' }] }
  expect(verifyFacts([fact, invalid], sources).verified).toHaveLength(0)
  expect(verifyFacts([fact, { ...party, value: { role: 'issuer', name: 'Different' } }], sources).verified).toHaveLength(0)
})

it('keeps legacy quote-only issuer facts held and requires role on v6 facts', () => {
  const { fact, sources } = jurisdiction(undefined, 'Example, the issuer, is based in London.')
  expect(verifyFacts([fact], sources).needsReview[0].reason).toBe('legacy_jurisdiction_role')
  expect(FactBundleSchema.safeParse({ schemaVersion: 3, facts: [fact], sources }).success).toBe(true)
  expect(FactBundleSchema.safeParse({ schemaVersion: 3, facts: [fact], sources, extraction: { promptVersion: 'facts-extract-v6', runA: {}, runB: {} } }).success).toBe(false)
  const explicit = { ...fact, value: { ...fact.value, role: 'issuer' } }
  expect(verifyFacts([explicit], sources, [], true).verified).toHaveLength(1)
})

it.each(['Stock Tokens', 'Fund Shares', 'Senior Notes', 'Fund Units', 'Bonds', 'TG Commodities', 'Paxos', 'Ondo Finance', 'Example Ltd', 'Example Inc', 'Example S.A.', 'FAST'])('agrees verbs for %s in both subject templates', subject => {
  const plural = ['Stock Tokens', 'Fund Shares', 'Senior Notes', 'Fund Units', 'Bonds'].includes(subject)
  const standard = candidate('grammar', `${subject} uses ERC-20.`, 'token_standard', { subject, standard: 'ERC-20' })
  const jurisdiction = candidate('grammar', `${subject} is incorporated in Jersey.`, 'jurisdiction', { role: 'issuer', subject, place: 'Jersey', basis: 'incorporated_in' })
  const sentences = [standard, jurisdiction].map(c => renderFact(FactSchema.parse(c.fact)).text)
  expect(sentences[0]).toContain(plural ? ' use the ' : ' uses the ')
  expect(sentences[1]).toContain(plural ? ' are incorporated ' : ' is incorporated ')
  expect(sentences).toMatchSnapshot()
})

it.each(['physical delivery', 'shipping', 'insurance'])('holds a fee scoped to the additional %s cost', appliesTo => {
  const quote = `In addition to the 25 bps fee for redemption, customers pay the cost of ${appliesTo}.`
  const { fact, sources } = candidate('fee', quote, 'fee', { action: 'redeem', rate: '25 bps', appliesTo, condition: quote })
  expect(verifyFacts([fact], sources).needsReview[0].reason).toBe('fee_scope_mismatch')
  expect(verifyFacts([{ ...fact, value: { ...fact.value, action: 'subscribe' } }], sources).needsReview[0].reason).toBe('fee_scope_mismatch')
  const bundle = { facts: [FactSchema.parse(fact)], sources }
  const row = buildQueue(bundle, context).find(row => row.reason === 'fee_scope_mismatch')!
  expect(() => validateDecision(bundle, context, { fingerprint: row.fingerprint, decision: 'approve' })).toThrow('fee_scope_mismatch')
  const corrected = FactSchema.parse({ ...fact, value: { ...fact.value, appliesTo: 'redemption' } })
  expect(verifyFacts([corrected], sources).verified).toHaveLength(1)
  expect(() => validateDecision(bundle, context, { fingerprint: row.fingerprint, decision: 'edit', value: corrected, reason: 'Fee charged for redemption.' })).not.toThrow()
})

it('holds the actual blind v5 XAUT fee and FAST manager jurisdiction', async () => {
  const dir = 'evals/agentic/facts/recorded/2026-12-11-extraction-v5'
  const inputs = await extractionInputs()
  for (const run of ['runA', 'runB']) {
    const raw = JSON.parse(await readFile(`${dir}/${run}/xaut.json`, 'utf8'))
    const fee = raw.facts.find((f: { type: string; value?: { appliesTo?: string } }) => f.type === 'fee' && f.value?.appliesTo === 'physical delivery')
    expect(verifyFacts([fee], inputs.find(i => i.id === 'xaut')!.sources).needsReview[0].reason).toBe('fee_scope_mismatch')
  }
  const report = await evaluateExtraction([`${dir}/runA`, `${dir}/runB`])
  expect(report.assets.find(a => a.id === 'fast')!.shown.some(f => covers(f, item))).toBe(false)
  expect(report.assets.find(a => a.id === 'xaut')!.shown.some(f => f.type === 'fee' && f.status === 'stated' && f.value.appliesTo === 'physical delivery')).toBe(false)
  expect(report.assets.every(a => a.trap)).toBe(true)
  expect(report.assets.reduce((n, a) => n + a.shown.length, 0)).toBeLessThan(25)
}, 30000)

it('does not borrow an issuer cue from a different subject in the quote', () => {
  const { fact, sources } = jurisdiction('issuer', 'Issuer is Alpha while Example is a London-based manager.')
  expect(verifyFacts([fact], sources).needsReview[0].reason).toBe('jurisdiction_role_unsupported')
})
