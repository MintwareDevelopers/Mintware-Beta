import { FieldSchema } from '../dossier/schema'
import { redemptionTerms } from '../redemption/terms'
import { z } from 'zod/v4'
import type { Source } from '../sources'

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(v => !/^0x0{40}$/i.test(v)).transform(v => v.toLowerCase())
const citation = z.object({ sourceId: z.string().min(1), contentHash: z.string().regex(/^0x[a-f0-9]{64}$/), page: z.number().int().positive(), quote: z.string().min(10) }).strict()
const established = z.object({ value: z.boolean(), citation }).strict()
/** Operator-reviewed dossier interpretation, never a model or HTTP verification flag. */
export const WrapperEvidenceSchema = z.object({
  redemption: FieldSchema.optional(),
  underlying: address,
  holdingRestricted: established,
  issuerMayRefuseTransfer: established,
  eligibleMintRedeem: established,
  wrapperCustody: established,
  issuerCommitment: established, // Keep wrapper allowlisted and provide a forced-redemption path.
  expectedNonRebasing: established,
  feeSink: address, // Reviewed treasury Safe.
  compliance: z.object({ type: z.enum(['none', 'isVerified', 'canTransfer', 'preTransferCheck', 'combined']), verifiedSelector: z.string().regex(/^0x[0-9a-fA-F]{8}$/), transferSelector: z.string().regex(/^0x[0-9a-fA-F]{8}$/), rebaseSelector: z.string().regex(/^0x[0-9a-fA-F]{8}$/), citation }).strict(),
  issuerFreezePower: established,
  controls: z.object({ pauseSelector: z.string().regex(/^0x[0-9a-fA-F]{8}$/), freezeSelector: z.string().regex(/^0x[0-9a-fA-F]{8}$/), citation }).strict(),
  issuer: address,
  operators: z.array(address).min(1).max(100),
  freezeEnabled: z.boolean().default(false),
  market: z.object({ kind: z.literal('MarketEngine'), quoteAsset: address, owner: address, priceSource: citation }).strict(),
}).strict()
export type WrapperEvidence = z.input<typeof WrapperEvidenceSchema>
export const WrapperPackageSchema = z.object({
  contract: z.literal('MintwareRwaWrapper'), chainId: z.literal(84532), underlying: address,
  constructor: z.tuple([address, address, z.string(), z.string(), z.boolean(), z.object({expectedNonRebasing:z.literal(true),feeSink:address,verifiedSelector:z.string(),transferSelector:z.string(),rebaseSelector:z.string()}).strict(), z.union([z.literal(0), z.literal(1)])]),
  issuerList: z.object({ issuer: address, operators: z.array(address), additionDelaySeconds: z.literal(172800), removal: z.literal('instant') }).strict(),
  market: z.object({ kind: z.literal('MarketEngine'), asset: z.literal('deployed wrapper'), quoteAsset: address, owner: address, priceSource: citation }).strict(),
  steps: z.array(z.string()), disclosures: z.array(z.string()),
  evidence: WrapperEvidenceSchema,
  executable: z.literal(false),
}).strict()
export type WrapperPackage = z.infer<typeof WrapperPackageSchema>
export function verifyWrapperEvidence(raw: WrapperEvidence, sources: Source[]) {
  const e = WrapperEvidenceSchema.parse(raw)
  const refs = [e.holdingRestricted, e.issuerMayRefuseTransfer, e.eligibleMintRedeem, e.wrapperCustody, e.issuerCommitment, e.expectedNonRebasing, e.compliance, e.issuerFreezePower, e.controls].map(x => x.citation).concat(e.market.priceSource)
  for (const c of refs) {
    const s = sources.find(s => s.sourceId === c.sourceId && s.contentHash === c.contentHash && !s.trust)
    if (!s?.sections.some(p => p.page === c.page && p.text.includes(c.quote))) throw Error('wrapper_evidence_unverified')
  }
  if (!e.issuerCommitment.value) throw Error('issuer commitment to continued allowlisting and forced redemption required')
  if (!e.expectedNonRebasing.value) throw Error('rebasing or multiplier underlyings require escalation')
  const verified = e.compliance.verifiedSelector !== '0x00000000'
  const transfer = e.compliance.transferSelector !== '0x00000000'
  if ((e.compliance.type === 'none' && (verified || transfer)) ||
      (e.compliance.type === 'isVerified' && (!verified || transfer)) ||
      (['canTransfer','preTransferCheck'].includes(e.compliance.type) && (!transfer || verified)) ||
      (e.compliance.type === 'combined' && (!verified || !transfer))) throw Error('compliance type and selectors mismatch')
  if (e.holdingRestricted.value) throw Error('holder_restriction: wrapping cannot circumvent restricted holding')
  if (e.issuerMayRefuseTransfer.value) throw Error('issuer may refuse any transfer')
  if (!e.eligibleMintRedeem.value || !e.wrapperCustody.value) throw Error('wrapper requires issuer-cooperative mint/redeem and custody')
  if (e.freezeEnabled && (!e.issuerFreezePower.value || e.controls.freezeSelector === '0x00000000')) throw Error('wrapper freeze exceeds established issuer powers')
  if (e.issuerFreezePower.value && e.controls.freezeSelector === '0x00000000') throw Error('underlying freeze must be monitored and passed through')
  if (new Set(e.operators).size !== e.operators.length) throw Error('duplicate_wrapper_operator')
  return e
}
export function prepareWrapper(chainId: number, underlying: string, raw: WrapperEvidence, sources: Source[]): WrapperPackage {
  const e = verifyWrapperEvidence(raw, sources)
  const terms = redemptionTerms(e.redemption, sources)
  if (chainId !== 84532 || e.underlying !== underlying.toLowerCase()) throw Error('wrapper_chain_or_identity_mismatch')
  if (e.market.quoteAsset === e.underlying) throw Error('wrapper_quote_equals_underlying')
  return WrapperPackageSchema.parse({
    contract: 'MintwareRwaWrapper', chainId, underlying: e.underlying,
    constructor: [e.underlying, e.issuer, e.controls.pauseSelector, e.controls.freezeSelector, e.freezeEnabled, {expectedNonRebasing:true,feeSink:e.feeSink,verifiedSelector:e.compliance.verifiedSelector,transferSelector:e.compliance.transferSelector,rebaseSelector:e.compliance.rebaseSelector}, terms.mode],
    issuerList: { issuer: e.issuer, operators: e.operators, additionDelaySeconds: 172800, removal: 'instant' },
    market: { ...e.market, asset: 'deployed wrapper' },
    steps: [terms.mode === 1 ? `Async exit: requestRedeem → wait for issuer fulfilment → redeem/withdraw claim. Stated notice: ${terms.noticeSeconds} seconds; not a settlement guarantee.` : 'Sync exit: redeem/withdraw underlying immediately subject to issuer controls.', 'Deploy wrapper with reviewed constructor arguments.', 'Issuer authorizes wrapper custody on underlying.', 'Issuer proposes each operator; wait 48 hours; issuer confirms each addition.', 'Resolve deployed wrapper as the MarketEngine asset; validate engine settings and simulate before any signature.'],
    disclosures: ["Wrapping doesn't change what the underlying is; minting stays with issuer-approved operators; the underlying decides redemption receiver eligibility.", 'wX is 1:1 while healthy; shortfall exits pay pro rata. Anyone can redeem if the underlying accepts the receiver. Secondary transfers are open; sanctions screening is an owner/legal decision, not implemented in v1.', e.freezeEnabled ? 'Issuer can freeze individual wX accounts (explicit opt-in, documented underlying power).' : 'Issuer cannot freeze wX accounts. Underlying pause/freeze still blocks mint/redeem.', 'The issuer can freeze or delist the wrapper itself and block all exits. Its commitment to continued allowlisting and forced redemption is evidence, not an on-chain guarantee. Rebasing is rejected by default; verify exact transfer deltas on a local fork. No upgradeability: migrate through eligible redemption and a newly reviewed wrapper.'],
    evidence: e, executable: false,
  })
}
