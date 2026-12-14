import { redemptionTerms } from '../redemption/terms'
import { prepareWrapper, verifyWrapperEvidence, type WrapperEvidence, type WrapperPackage } from './wrapper'
import { SourceSchema, type Source } from '../sources'
import { FactBundleSchema, type FactBundle } from '../facts/schema'
import { automaticReview } from '../facts/extract'
import { verify } from '../dossier/verify'
import { tokenIdentityIssues, documentIdentity } from '../dossier/identity'
import type { Extraction } from '../dossier/schema'
import type { OnchainEvidence } from '../onchain'
import type { AssetVersion } from '../domain'
import type { LaunchFacts } from '../launch/facts'
import type { LaunchPackage } from '../launch/types'
import { AppraisalPolicySchema } from '../launch/owned'
import { proposeLaunch } from '../launch/propose'
import { launchFixtureProvider } from '../modelGateway'
import { routes, type Kind } from '../monitor/checks'
import { digest } from '../ops/store'
import opsPolicy from '../../../config/agentic/ops-policy.json'
import appraisalPolicy from '../../../config/agentic/appraisal-policy.json'
import {
  AssetIntakeSchema,
  OnboardingPackageSchema,
  address,
  type AssetIntake,
  type PolicyFact,
  type ForkTest,
} from './types'
import { router, question } from './routing'
import { selectTemplate } from './select'

/** Trusted operator snapshots, never HTTP/model-controlled verification flags. No live model provider. */
export type BuildEvidence = {
  sources: Source[]
  bundle: FactBundle
  extraction: Extraction
  onchain?: OnchainEvidence
  dossier?: AssetVersion
  proposal?: LaunchPackage
  launchFacts?: LaunchFacts
  now: number
  fixture: boolean
  wrapper?: WrapperEvidence
  knownImplementations: string[]
}
export const intakeFingerprint = (input: AssetIntake) => {
  const { answers: _answers, ...base } = AssetIntakeSchema.parse(input)
  return digest({
    ...base,
    tokenAddresses: [...base.tokenAddresses].sort(),
    documents: [...base.documents].sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
  })
}
export function packageFingerprint(
  input:
    | Omit<import('./types').OnboardingPackage, 'packageFingerprint'>
    | import('./types').OnboardingPackage,
) {
  const { packageFingerprint: _fingerprint, ...body } = input as import('./types').OnboardingPackage
  return digest(body)
}
export async function buildOnboarding(
  raw: AssetIntake,
  evidence: BuildEvidence,
  fork?: (p: LaunchPackage) => Promise<ForkTest>,
) {
  const intake = AssetIntakeSchema.parse(raw)
  const fingerprint = intakeFingerprint(intake)
  const routing = router(fingerprint, intake.chainId)
  const sources = evidence.sources.map((s) => SourceSchema.parse(s))
  if (
    digest(intake.documents.slice().sort((a, b) => a.sourceId.localeCompare(b.sourceId))) !==
    digest(
      sources
        .map(({ sourceId, contentHash }) => ({ sourceId, contentHash }))
        .sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
    )
  )
    throw Error('intake_source_mismatch')
  const bundle = FactBundleSchema.parse(evidence.bundle)
  if (digest(bundle.sources.map((s) => SourceSchema.parse(s))) !== digest(sources))
    throw Error('bundle_source_mismatch')
  const reviewed = automaticReview(bundle)
  const verified = verify(evidence.extraction, sources, evidence.onchain)
  const notices = [
    'Fixture provider only. Package approval does not authorize deployment or change live policies.',
  ]
  const policies: PolicyFact[] = []
  const add = (
    field: PolicyFact['field'],
    value: string | null,
    status: PolicyFact['status'],
    ids: string[],
    provenance: PolicyFact['provenance'] = 'document',
  ) => {
    const f: PolicyFact = {
      factId: `policy-${field}`,
      field,
      value,
      status,
      evidence: ids,
      provenance,
      reviewed: false,
    }
    policies.push(f)
    return f
  }
  const field = (
    key: PolicyFact['field'],
    sourceKey: keyof typeof verified,
    value?: string | null,
  ) => {
    const f = verified[sourceKey]
    const raw = evidence.extraction[sourceKey]
    if (raw.status === 'conflicting' || f.status === 'conflicting')
      return add(
        key,
        f.status === 'conflicting' ? f.value : raw.value,
        'conflicting',
        [...raw.citations, ...f.citations].map((c) => c.sourceId),
      )
    if (raw.status === 'stated' && f.status === 'unknown')
      return add(
        key,
        raw.value,
        'stated',
        raw.citations.map((c) => c.sourceId),
      )
    return add(
      key,
      f.status === 'stated' ? (value === undefined ? f.value : value) : null,
      f.status === 'stated' ? 'verified' : f.status,
      f.citations.map((c) => c.sourceId),
    )
  }
  if (sources.some((s) => s.trust))
    routing.emit(
      'profile',
      'escalate',
      'Untrusted document cannot establish onboarding policy.',
      sources.filter((s) => s.trust).map((s) => s.sourceId),
    )
  routing.emit(
    'profile',
    'auto',
    `${reviewed.verified.length} typed facts verified automatically; no fact-by-fact approval.`,
    reviewed.verified.map((f) => f.factId),
  )
  notices.push(
    ...reviewed.needsReview.map((f) => `${f.factId}: ${f.reason}`),
    ...reviewed.dropped.map((f) => `${f.factId}: ${f.reason}`),
  )
  const transfer = field('transfer_policy', 'transferRestrictions')
  const priceValue = verified.markOrNavSource.value
  let appraisal: ReturnType<typeof AppraisalPolicySchema.parse> | undefined
  try {
    appraisal = AppraisalPolicySchema.parse(JSON.parse(priceValue ?? ''))
  } catch {
    /* Operations prepare structured settings when needed. */
  }
  field(
    'price_policy',
    'markOrNavSource',
    priceValue === 'PAXG_USD_24_7'
      ? 'oracle'
      : appraisal
      ? 'appraisal'
      : priceValue === 'issuer'
      ? 'issuer'
      : priceValue,
  )
  for (const key of ['claim', 'backing', 'eligibility'] as const) field(key, key)
  if (transfer.value === 'permissioned')
    add(
      'appraisal_policy',
      appraisal ? JSON.stringify(appraisal) : null,
      appraisal ? 'verified' : 'unknown',
      verified.markOrNavSource.citations.map((c) => c.sourceId),
    )
  const chain = evidence.onchain
  const identity = documentIdentity(sources, chain)
  const token = add(
    'token_address',
    intake.tokenAddresses[0] ?? null,
    chain && identity.status === 'verified' ? 'verified' : 'unknown',
    chain ? [chain.source.sourceId] : [],
    'onchain',
  )
  if (intake.tokenAddresses.length > 1)
    routing.emit(
      'identity',
      'escalate',
      'Multiple token addresses require an explicit asset identity.',
      intake.tokenAddresses,
    )
  if (!intake.tokenAddresses.length) notices.push('no token contract address in the documents')
  if (chain) {
    if (
      chain.chainId !== intake.chainId ||
      chain.address.toLowerCase() !== intake.tokenAddresses[0]
    )
      routing.emit(
        'identity',
        'escalate',
        'Token identity mismatch: intake and on-chain observation differ.',
        [chain.source.sourceId],
      )
    for (const issue of tokenIdentityIssues(sources, chain))
      routing.emit('identity', 'escalate', issue.detail, [chain.source.sourceId])
    const implementation = chain.probes.implementation
    if (
      implementation === null ||
      implementation === undefined ||
      (typeof implementation === 'string' &&
        !/^0x0+$/.test(implementation) &&
        !evidence.knownImplementations.includes(implementation.toLowerCase()))
    )
      routing.emit(
        'identity',
        'escalate',
        'Custom contract behaviour: proxy with unknown implementation.',
        [chain.source.sourceId],
      )
  }
  // Typed conflicts remain conflicts even if citation verification withheld them.
  const policyKeys = {
    claim: 'claim',
    backing: 'backing',
    eligibility: 'eligibility',
    transferRestrictions: 'transfer_policy',
    markOrNavSource: 'price_policy',
  } as const
  for (const f of bundle.facts)
    if (f.status === 'conflicting' && f.field in policyKeys) {
      const target = policies.find(
        (p) => p.field === policyKeys[f.field as keyof typeof policyKeys],
      )
      if (target) {
        target.status = 'conflicting'
        target.value = f.sides.flatMap((side) => side.citations.map((c) => c.quote)).join(' / ')
      }
    }
  if (!evidence.proposal && !evidence.wrapper) add('launch_settings', null, 'unknown', [])
  const baseline = new Map(
    policies
      .filter(
        (f) =>
          f.status === 'unknown' &&
          !['launch_settings', 'appraisal_policy'].includes(f.field) &&
          !(f.field === 'token_address' && f.value),
      )
      .map((f) => [question(f.field, fingerprint, intake.chainId).id, f]),
  )
  const seen = new Set<string>()
  const proposal = evidence.proposal
  for (const answer of intake.answers ?? []) {
    if (answer.intakeFingerprint !== fingerprint) {
      notices.push('Ignored stale answer for a different intake fingerprint.')
      continue
    }
    const target = baseline.get(answer.questionId)
    if (!target || seen.has(answer.questionId)) {
      routing.emit(
        'profile',
        'escalate',
        'Answer cannot override established evidence or answer an unasked question.',
        [answer.questionId],
      )
      continue
    }
    seen.add(answer.questionId)
    let value = answer.value
    try {
      if (target.field === 'token_address') {
        value = address.parse(value)
        if (chain && value !== chain.address.toLowerCase())
          throw Error('answer_onchain_identity_override')
      } else if (
        target.field === 'transfer_policy' &&
        !['freely_transferable', 'permissioned', 'issuer_wrapper', 'holding_restricted'].includes(value)
      )
        throw Error('invalid_transfer_answer')
      else if (
        target.field === 'price_policy' &&
        !['oracle', 'appraisal', 'issuer'].includes(value)
      )
        throw Error('invalid_price_answer')
      Object.assign(target, {
        status: 'verified',
        value,
        reviewed: true,
        provenance: 'issuer_answer',
        questionId: answer.questionId,
        intakeFingerprint: fingerprint,
        evidence: [],
        label: 'stated by issuer',
      })
    } catch {
      routing.emit(
        'profile',
        'escalate',
        'Answer is invalid or attempts to override an on-chain identity read.',
        [answer.questionId],
      )
    }
  }
  for (const key of [
    'claim',
    'backing',
    'eligibility',
    'transferRestrictions',
    'markOrNavSource',
  ] as const)
    if (evidence.extraction[key].status === 'conflicting')
      routing.emit(
        'profile',
        'escalate',
        `Conflicting blocking fact: ${
          evidence.extraction[key].value ?? 'the documents disagree'
        }. ${evidence.extraction[key].citations.map((c) => c.quote).join(' / ')}`,
        [`dossier-${key}`],
      )
  // Preserve raw blocking conflicts even when citation verification withholds them.
  for (const f of bundle.facts)
    if (
      f.status === 'conflicting' &&
      ['claim', 'backing', 'eligibility', 'transferRestrictions', 'markOrNavSource'].includes(
        f.field,
      )
    )
      routing.emit(
        'profile',
        'escalate',
        `Conflicting blocking fact: ${f.sides
          .flatMap((side) => side.citations.map((c) => c.quote))
          .join(' / ')}`,
        [f.factId],
      )
  const refusal = bundle.facts
    .filter(
      (f) =>
        f.type === 'issuer_powers' &&
        f.status === 'stated' &&
        f.value.power === 'refuse_transfer' &&
        f.value.present,
    )
    .map((f) => f.factId)
  const mintRedeem = reviewed.verified.some(
    (f) =>
      f.type === 'redemption_route' &&
      f.status === 'stated' &&
      f.value.via === 'issuer' &&
      f.value.who !== null,
  )
  if ((evidence.wrapper || transfer.value === 'issuer_wrapper') && bundle.facts.some(f =>
    f.type === 'eligible_holders' && f.status === 'stated' && f.value.only && f.value.who !== 'anyone' &&
    (f.value.action === 'hold' || f.value.action === undefined)))
    routing.emit('template', 'escalate', 'holder_restriction: restricted or unspecified holding cannot be opened by wrapping', [])
  let wrapperEvidenceReady = false
  let wrapperPackage: WrapperPackage | undefined
  if (evidence.wrapper) {
    try {
      verifyWrapperEvidence(evidence.wrapper, sources)
      if (transfer.value !== 'issuer_wrapper') throw Error('wrapper transfer policy must explicitly establish issuer-only buy/redeem restrictions')
      wrapperEvidenceReady = true
      let termsReady = false
      try {
        if (bundle.facts.some(f => f.field === 'redemption' && f.status === 'conflicting')) throw Error('redemption_terms_conflicting')
        redemptionTerms(evidence.extraction.redemption, sources); termsReady = true
      } catch {
        routing.fact('redemption', add('redemption', null, 'unknown', []))
      }
      if (termsReady) wrapperPackage = prepareWrapper(intake.chainId, token.value ?? '', {...evidence.wrapper, redemption: evidence.extraction.redemption}, sources)
    } catch (error) { routing.emit('template', 'escalate', String(error), []) }
  }
  const selected = selectTemplate(intake.chainId, policies, refusal, mintRedeem || wrapperEvidenceReady, intake.poolChoice)
  for (const f of policies)
    routing.fact(
      f.field === 'token_address'
        ? 'identity'
        : f.field === 'launch_settings'
        ? 'settings'
        : ['claim', 'backing', 'eligibility'].includes(f.field)
        ? 'profile'
        : 'template',
      f,
    )
  if (token.provenance === 'issuer_answer' && !chain)
    routing.emit(
      'identity',
      'escalate',
      'Stated by issuer; token address still requires an independent on-chain identity read.',
      [token.factId],
    )
  for (const [key, f] of Object.entries(verified))
    if (
      f.status === 'unknown' &&
      !['claim', 'backing', 'eligibility', 'transferRestrictions', 'markOrNavSource'].includes(key)
    )
      notices.push(`${key}: unknown; non-blocking package note.`)
  const oracleNeedsIdentity =
    transfer.value === 'freely_transferable' &&
    policies.find((f) => f.field === 'price_policy')?.value === 'oracle'
  const templateNeedsAnswers = policies.some(
    (f) =>
      f.status === 'unknown' &&
      (['transfer_policy', 'price_policy'].includes(f.field) ||
        (f.field === 'token_address' && oracleNeedsIdentity)),
  )
  if (
    refusal.length ||
    (selected.template === 'escalate' && !templateNeedsAnswers)
  )
    routing.emit('template', 'escalate', selected.templateReasons.at(-1)!, refusal)
  else if (selected.template !== 'escalate')
    routing.emit(
      'template',
      'auto',
      selected.templateReasons.at(-1)!,
      policies.map((f) => f.factId),
    )
  else routing.emit('template', 'ask', 'Template selection awaits the listed answers.', [])
  let launchPackage: LaunchPackage | undefined
  let forkTest: ForkTest | undefined
  const blocked = () =>
    routing.escalations.length > 0 ||
    routing.questions.length > 0 ||
    routing.operationsTasks.length > 0
  if (selected.template === 'C_issuer_wrapper') {
    if (!wrapperPackage && !routing.questions.some(q => q.field === 'redemption')) routing.emit('settings', 'escalate', 'Verified wrapper custody, holding, controls, issuer list and market settings are required.', [])
    else if (!blocked()) {
      routing.emit('settings', 'auto', 'Wrapper deployment, timelocked issuer list and wX MarketEngine preparation included.', [])
      routing.emit('validation', 'auto', 'Wrapper evidence and constructor validated; resolved engine settings still require simulation before signing.', [])
    }
  } else if (!blocked() && proposal && evidence.dossier && evidence.launchFacts) {
    // Verified policy is applied to a draft, never stamped as a human publication.
    const d = structuredClone(evidence.dossier)
    for (const f of policies.filter((f) => f.status === 'verified')) {
      const key = (
        {
          transfer_policy: 'transferRestrictions',
          claim: 'claim',
          backing: 'backing',
          eligibility: 'eligibility',
          appraisal_policy: 'markOrNavSource',
        } as const
      )[f.field as 'transfer_policy' | 'claim' | 'backing' | 'eligibility' | 'appraisal_policy']
      if (key && d.dossier) {
        if (f.provenance === 'issuer_answer')
          d.dossier[key] = {
            status: 'stated',
            value: f.value,
            citations: [],
            reason: 'verified_quote',
          }
        else if (d.dossier[key].value !== f.value)
          routing.emit(
            'settings',
            'escalate',
            `Settings dossier disagrees with verified ${f.field}.`,
            [f.factId],
          )
      }
    }
    d.status = 'draft'
    d.review = null
    d.evidence.forEach((e) => {
      e.review = null
    })
    if (blocked()) {
      /* Keep settings disagreement as an escalation. */
    } else if (d.token.chainId !== intake.chainId || d.token.address !== token.value)
      routing.emit('settings', 'escalate', 'Settings dossier identity does not match intake.', [
        token.factId,
      ])
    else {
      const expectedKind = selected.template === 'A_open_oracle' ? 'hookless' : 'owned_pool'
      if (proposal.engineKind !== expectedKind || (proposal.engineKind === 'hookless' && (proposal.poolMode ?? 'existing_third_party') !== (intake.poolChoice ?? 'existing_third_party')))
        routing.emit('settings', 'escalate', 'Proposal does not match the selected template.', [])
      else {
        routing.emit(
          'settings',
          'auto',
          'Fixture proposal prepared with human role placeholders.',
          [],
        )
        const validation = await proposeLaunch(
          d,
          evidence.launchFacts,
          launchFixtureProvider({
            package: proposal,
            rationale: 'Onboarding pre-signoff settings; fixture provider only.',
          }),
          evidence.now,
          'pre_signoff',
        )
        if (!validation.ok)
          for (const reason of validation.reasons)
            routing.emit('validation', 'escalate', reason, [])
        else {
          launchPackage = proposal
          routing.emit(
            'validation',
            'auto',
            'Existing launch validator passed all pre-signoff checks.',
            [],
          )
        }
      }
    }
  } else if (!blocked())
    routing.fact(
      'settings',
      policies.find((f) => f.field === 'launch_settings') ??
        add('launch_settings', null, 'unknown', []),
    )
  if (!routing.routing.some((e) => e.step === 'settings'))
    routing.emit(
      'settings',
      blocked() ? (routing.escalations.length ? 'escalate' : 'ask') : 'auto',
      'Settings depend on the earlier intake checks.',
      [],
    )
  if (!routing.routing.some((e) => e.step === 'validation'))
    routing.emit(
      'validation',
      routing.escalations.length ? 'escalate' : 'ask',
      'Validation awaits a complete, unblocked launch package.',
      [],
    )
  if (wrapperPackage && !blocked()) {
    forkTest = {status:'not_run', reason:'Local wrapper rehearsal required; resolved engine settings must be validated separately.', chainId:intake.chainId, launchFingerprint:digest(wrapperPackage), evidence:[]}
    routing.emit('fork_test', 'auto', forkTest.reason, [])
  } else if (launchPackage && !blocked()) {
    forkTest = fork
      ? await fork(launchPackage)
      : {
          status: 'not_run',
          reason: 'Fork not requested; fixture validation only.',
          chainId: intake.chainId,
          launchFingerprint: digest(launchPackage),
          evidence: [],
        }
    if (forkTest.launchFingerprint !== digest(launchPackage) || forkTest.chainId !== intake.chainId)
      routing.emit(
        'fork_test',
        'escalate',
        'Fork result is bound to a different package or chain.',
        [],
      )
    else if (forkTest.status === 'failed')
      routing.emit(
        'fork_test',
        'escalate',
        `Failed fork test: ${forkTest.reason}`,
        forkTest.evidence,
      )
    else routing.emit('fork_test', 'auto', forkTest.reason, forkTest.evidence)
  } else
    routing.emit(
      'fork_test',
      routing.escalations.length ? 'escalate' : 'ask',
      selected.template === 'C_issuer_wrapper' && !blocked() ? 'Wrapper fork rehearsal not run; use scripts/agentic/t28-wrapper-fork.mjs.' : 'No fork deployment attempted: intake is blocked.',
      [],
    )
  const kinds: Kind[] = [
    'documents',
    'token_identity',
    'market_state',
    'pool_band',
    ...(selected.template === 'B_permissioned_pool'
      ? (['appraisal', 'permissions'] as Kind[])
      : (['feed_freshness'] as Kind[])),
  ]
  const monitoring = {
    approvalRequired: true as const,
    live: false as const,
    checks: [...kinds.map((kind) => ({ kind, route: routes(kind, 'critical') })), ...(selected.template === 'C_issuer_wrapper' ? ['wrapper_backing', 'wrapper_controls', 'wrapper_issuer_list', ...(wrapperPackage?.constructor[6] === 1 ? ['wrapper_redemption_overdue', 'wrapper_claimable_reserve'] : [])].map(kind => ({kind, route: ['issuer', 'operator', 'investor_notice']})) : [])],
    policies: [
      {
        path: 'config/agentic/ops-policy.json',
        contentHash: digest(opsPolicy),
        action: 'approve engine-specific policy' as const,
      },
      ...(selected.template === 'B_permissioned_pool'
        ? [
            {
              path: 'config/agentic/appraisal-policy.json',
              contentHash: digest(appraisalPolicy),
              action: 'approve engine-specific policy' as const,
            },
          ]
        : []),
    ],
  }
  routing.emit(
    'monitoring',
    'auto',
    'Monitoring routes and engine-specific policy approvals prepared; no live configuration changed.',
    monitoring.policies.map((p) => p.path),
  )
  const questionNotice = routing.escalations.length
    ? `No questions: ${
        refusal.length
          ? 'the documents show issuer may refuse any transfer'
          : routing.escalations[0].reason
      }; this asset can't be onboarded as-is.`
    : undefined
  if (routing.escalations.length) routing.suppressBlockedWork()
  const body = {
    version: 'onboarding-v1' as const,
    assetId: intake.assetId,
    chainId: intake.chainId,
    intakeFingerprint: fingerprint,
    evidenceFingerprint: digest(evidence),
    fixture: evidence.fixture,
    profile: { facts: reviewed.verified, policyFacts: policies, notices },
    ...selected,
    ...(launchPackage ? { launchPackage } : {}),
    ...(wrapperPackage && !blocked() ? { wrapperPackage } : {}),
    ...(forkTest ? { forkTest } : {}),
    monitoring,
    routing: routing.routing,
    questions: routing.questions,
    operationsTasks: routing.operationsTasks,
    ...(questionNotice ? { questionNotice } : {}),
    escalations: routing.escalations,
    status: routing.escalations.length
      ? ('escalated' as const)
      : routing.questions.length || routing.operationsTasks.length
      ? ('needs_answers' as const)
      : ('ready_for_signoff' as const),
    executable: false as const,
  }
  return OnboardingPackageSchema.parse({ ...body, packageFingerprint: packageFingerprint(body) })
}
