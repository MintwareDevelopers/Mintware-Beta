import { digest } from '../ops/store'
import { agenticChains } from '../chains'
import type { OnboardingPackage, PolicyFact, RoutingEntry } from './types'

export const questionTemplates = {
  redemption: () => 'Provide cited redemption terms: instant redemption or an unambiguous notice duration and calendar convention.',
  token_address: (chain: string) => `Which address is the token contract on ${chain}?`,
  transfer_policy: () => 'Can a smart contract hold the token, or must holders be allowlisted?',
  price_policy: () =>
    'Is the valuation supplied by an external oracle, an appraisal, or the issuer?',
  claim: () => 'What legal claim does the token holder own?',
  backing: () => 'Which assets back the token?',
  eligibility: () => 'Who is eligible to hold the token?',
  appraisal_policy: () =>
    'Prepare and verify the appraisal schedule, exit timing, checker address and report reference.',
  launch_settings: () => 'Prepare and validate the launch settings.',
} as const
export function question(field: PolicyFact['field'], intakeFingerprint: string, chainId: number) {
  return {
    type: 'issuer_question' as const,
    id: digest({ version: 'onboarding-v1', field, intakeFingerprint }),
    intakeFingerprint,
    field,
    text: questionTemplates[field](agenticChains[chainId]?.name ?? `chain ${chainId}`),
  }
}
export function router(intakeFingerprint: string, chainId: number) {
  const routing: RoutingEntry[] = []
  const questions: OnboardingPackage['questions'] = []
  const operationsTasks: OnboardingPackage['operationsTasks'] = []
  const escalations: OnboardingPackage['escalations'] = []
  const emit = (
    step: string,
    outcome: RoutingEntry['outcome'],
    reason: string,
    evidence: string[] = [],
  ) => {
    routing.push({ step, outcome, reason, evidence })
    if (outcome === 'escalate') escalations.push({ step, reason, evidence })
  }
  const task = (field: PolicyFact['field'], text: string) => {
    if (!operationsTasks.some((t) => t.field === field))
      operationsTasks.push({
        ...question(field, intakeFingerprint, chainId),
        type: 'operations_task',
        text,
      })
  }
  return {
    routing,
    questions,
    operationsTasks,
    escalations,
    emit,
    task,
    suppressBlockedWork() {
      questions.splice(0)
      operationsTasks.splice(0)
      // Neither issuer questions nor operations tasks survive a blocking escalation.
      for (const entry of routing)
        if (entry.outcome === 'ask') {
          entry.outcome = 'escalate'
          entry.reason = 'Onboarding is blocked by the recorded escalation.'
        }
    },
    fact(step: string, fact: PolicyFact, blocking = true) {
      if (fact.status === 'verified') {
        emit(
          step,
          'auto',
          `${fact.factId}: verified${
            fact.provenance === 'issuer_answer' ? ' — stated by issuer' : ''
          }`,
          [fact.factId, ...fact.evidence],
        )
        return
      }
      if (fact.status === 'stated') {
        emit(
          step,
          'escalate',
          'The document statement needs evidence verification before onboarding.',
          [fact.factId, ...fact.evidence],
        )
        return
      }
      if (!blocking) {
        emit(step, 'auto', `${fact.field} is unknown; retained as a package note`, [fact.factId])
        return
      }
      if (fact.status === 'conflicting') {
        emit(
          step,
          'escalate',
          `Conflicting blocking fact: ${fact.value ?? 'the documents disagree'}`,
          [fact.factId],
        )
        return
      }
      if (
        ['launch_settings', 'appraisal_policy'].includes(fact.field) ||
        (fact.field === 'token_address' && fact.value)
      ) {
        task(
          fact.field,
          fact.field === 'token_address'
            ? 'Verify the supplied token address against the chain and documents.'
            : question(fact.field, intakeFingerprint, chainId).text,
        )
        emit(step, 'ask', operationsTasks.at(-1)!.text, [fact.factId])
        return
      }
      if (questions.some((q) => q.field === fact.field)) return
      if (questions.length === 5) {
        emit(
          step,
          'escalate',
          'More than five blocking questions; an operator must resolve the intake.',
          [fact.factId],
        )
        return
      }
      const q = question(fact.field, intakeFingerprint, chainId)
      questions.push(q)
      emit(
        step,
        'ask',
        fact.field === 'token_address' && !fact.value
          ? `no token contract address in the documents. ${q.text}`
          : q.text,
        [fact.factId],
      )
    },
  }
}
