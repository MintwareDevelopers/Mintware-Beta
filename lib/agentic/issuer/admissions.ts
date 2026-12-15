import { z } from 'zod'
import entries from '@/config/agentic/issuer-wrap-admissions.json'
import { prepareWrapper, type WrapperEvidence } from '../onboarding/wrapper'
import { SourceSchema } from '../sources'
import type { IssuerAdmission } from './setup'

const schema = z.object({
  runtimeCodeHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  adminSelector: z.string().regex(/^0x[0-9a-fA-F]{8}$/).refine(s => s !== '0x00000000'),
  // Runtime hashes cannot establish a proxy's implementation or unknown delegatecall powers.
  reviewedNonUpgradeable: z.literal(true),
  evidence: z.unknown(), sources: z.array(SourceSchema),
}).strict()

/** Operator-reviewed, repository-owned admission only. Never accept this from browser storage. */
export function issuerAdmissions(raw: unknown = entries): IssuerAdmission[] {
  return z.array(schema).parse(raw).map(entry => {
    const evidence = entry.evidence as WrapperEvidence
    const pkg = prepareWrapper(84532, evidence.underlying, evidence, entry.sources)
    return { underlying: pkg.underlying as IssuerAdmission['underlying'],
      runtimeCodeHash: entry.runtimeCodeHash as `0x${string}`,
      adminSelector: entry.adminSelector as `0x${string}`, constructor: pkg.constructor,
      disclosures: pkg.disclosures }
  })
}
