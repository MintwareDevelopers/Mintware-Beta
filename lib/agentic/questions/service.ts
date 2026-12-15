import { z } from 'zod'
import { answer } from '../servicing/answers'
import type { Sentence } from '../servicing/report'
import { registry } from '../supervisor/registry'
import { listMarketEngines } from '@/lib/gateway/marketEngine'
import type { getServiceClient } from '@/lib/web2/supabase'

export const unavailable = "We can't answer that here."
export const routed = "We've passed this to the team. We'll get back to you."
export const bodySchema = z.object({
  engine: z.string().regex(/^0x[\da-fA-F]{40}$/).transform(s => s.toLowerCase()),
  question: z.string().min(1).max(300).refine(s => s.trim().length > 0),
}).strict()

/** A deliberately narrow plain-English transport; classification remains closed vocabulary.
 * No contact details, links, wallet/IP/postal addresses, markup or invisible characters. */
export function allowedQuestion(question: string): boolean {
  const q = question.normalize('NFKC')
  return q === question && /^[a-zA-Z0-9 ,?!.'’()\-]+$/.test(q)
    && !/(?:https?|www|mailto|javascript)\b|\b[a-z0-9-]+\s*\.\s*[a-z]{2,}\b|@|0x[\da-f]+|\b[a-z0-9]{26,}\b|\d{3}|\b\d+\s+[a-z]+(?:\s+[a-z]+){0,3}\s+(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|way|court|ct|boulevard|blvd)\b/i.test(q)
}
const factSchema = z.object({
  id: z.string().regex(/^(?:status|appraisal|fees:[a-z0-9-]+|wrapper-exit:[a-z0-9-]+|administrator-nav)$/),
  text: z.string().min(1).max(1500),
  source_label: z.string().min(1).max(160),
  source_url: z.string().url().refine(s => new URL(s).protocol === 'https:' && !new URL(s).username && !new URL(s).password),
  source_hash: z.string().regex(/^[a-f0-9]{64}$/),
})
export type QuestionReply = { status: 'answered'; answers: { text: string; sources: { label: string; url: string }[] }[] }
  | { status: 'routed' | 'unavailable'; message: string }

export async function submitQuestion(db: ReturnType<typeof getServiceClient>, engine: string, question: string): Promise<QuestionReply> {
  const entry = registry.find(e => e.kind !== 'card_fixture' && e.address.toLowerCase() === engine)
  if (!entry) return { status: 'unavailable', message: unavailable }
  const markets = await listMarketEngines(db, entry.chainId)
  if (!markets.some(m => m.engineAddress === engine && m.verified)) return { status: 'unavailable', message: unavailable }
  const { data, error } = await db.rpc('agentic_question_facts', { p_engine: engine, p_chain: entry.chainId })
  if (error) throw Error('questions_unavailable')
  const rows = z.array(factSchema).max(30).parse(data)
  const facts: Sentence[] = rows.map(f => ({ id: f.id, text: f.text, citations: [{ kind: 'document',
    sourceId: f.source_label, sourceUrl: f.source_url, sourceHash: f.source_hash, reviewer: 'reviewed-public-fact' }] }))
  const result = answer(facts, question)
  // Anonymous market questions cannot establish an individual's position or earnings.
  if (result.status === 'answered' && !['position', 'earned', 'action'].includes(result.intent)) return { status: 'answered', answers: result.sentences.map(s => ({ text: s.text,
    sources: s.citations.flatMap(c => c.kind === 'document' ? [{ label: c.sourceId!, url: c.sourceUrl }] : []) })) }
  const saved = await db.rpc('agentic_holder_question', { p_engine: engine, p_chain: entry.chainId,
    p_entry: entry.id, p_question: question })
  if (saved.error || saved.data !== true) throw Error('questions_unavailable')
  return { status: 'routed', message: routed }
}
