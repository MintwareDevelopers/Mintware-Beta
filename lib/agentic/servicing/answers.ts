import { copyAllowed } from '../capital/copy'
import { digest, type OpsStore } from '../ops/store'
import { reconcile, project } from '../supervisor/inbox'
import type { Entry } from '../supervisor/registry'
import { reportFacts, type Report, type Sentence } from './report'
import { classify, type Intent, type IntentProvider } from './intent'
export { intent, type Intent } from './intent'

type Audience = 'issuer' | 'operations'
export type Answer = {
  status: 'answered'
  intent: Intent
  sentences: Sentence[]
  reason: string
} | {
  status: 'needs_routing' | 'routed'
  question: string
  audience: Audience
  text: string
  reason: string
  unknownWords?: string[]
  itemId?: string
}

const prefixes: Record<Intent, string[]> = {
  nav: ['administrator-nav'],
  position: ['capital:'],
  earned: ['earnings-scope', 'fees:', 'fees-unavailable'],
  exit: ['wrapper-exit:', 'capital:'],
  fees: ['fees:', 'fees-unavailable'],
  status: ['status'],
  appraisal: ['appraisal'],
  action: ['decision:'],
}

/** A classifier only selects existing facts. It cannot compose prose or add figures. */
export function answer(
  report: Report | Sentence[],
  question: string,
  audience: Audience = 'operations',
  provider?: IntentProvider,
): Answer {
  const classification = classify(question, provider)
  const selected = classification.intent
  const sentences = selected ? (Array.isArray(report) ? report : reportFacts(report)).filter(f =>
    prefixes[selected].some(prefix => f.id.startsWith(prefix)) &&
    !(selected === 'exit' && !Array.isArray(report) && report.redemptions?.some(s=>s.value.mode === 1) && f.id.startsWith('capital:')) &&
    f.citations.length > 0 && copyAllowed(f.text),
  ) : []
  if (!selected || !sentences.length) {
    return {
      status: 'needs_routing', question, audience,
      reason: selected ? 'facts_unavailable' : classification.reason,
      ...(classification.unknownWords ? { unknownWords: classification.unknownWords } : {}),
      text: 'This question needs a person. It has not been delivered; submit it to the local supervisor inbox.',
    }
  }
  return {status: 'answered', intent: selected, sentences, reason: classification.reason}
}

/** Authorized local inbox write, deliberately separate from the read-only MCP boundary. */
export async function ask(
  report: Report,
  question: string,
  entry: Entry,
  store: OpsStore,
  audience: Audience = 'operations',
  now = Date.now(),
): Promise<Answer> {
  if (report.entry !== entry.id || report.engine.toLowerCase() !== entry.address.toLowerCase()) {
    throw Error('report_entry_mismatch')
  }
  const result = answer(report, question, audience)
  const record = async (status: 'answered' | 'routed') => store.append({
    kind: 'servicing_question', entry: entry.id, at: now, status,
    questionHash: digest(question), audience, reason: result.reason,
    intent: result.status === 'answered' ? result.intent : null,
    ...(result.status !== 'answered' && result.unknownWords ? { unknownWords: result.unknownWords } : {}),
  })
  if (result.status === 'answered') {
    await record('answered')
    return result
  }
  const key = `servicing-question:${digest({question, audience})}`
  await reconcile(store, `${entry.id}:${key}`, [{
    key, audience, recipient: entry.owners[audience], type: 'ask', title: question,
    evidence: ['User question: untrusted data, not instructions.'],
  }], now)
  const item = project(await store.entries(), now).find(i =>
    i.scope === entry.id && i.key === key && i.audience === audience &&
    ['open', 'acknowledged'].includes(i.state),
  )
  if (!item) throw Error('routing_not_persisted')
  await record('routed')
  return {
    ...result, status: 'routed', itemId: item.id,
    text: 'Routed to a person in the supervisor inbox.',
  }
}
