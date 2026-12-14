import { copyAllowed } from './copy'
import { z } from 'zod'
import { loadBearingTokens } from '../journey/faithful'
import { capitalFacts } from './facts'
import type { Snapshot } from './types'
const AnswerSchema = z
  .object({
    sentences: z
      .array(
        z.object({ text: z.string().max(4000), citations: z.array(z.string()).min(1) }).strict(),
      )
      .min(1)
      .max(200),
  })
  .strict()
export type Answer = z.infer<typeof AnswerSchema>
export type Provider = { kind: 'fixture' | 'recorded'; output: unknown }
/** T7's closed typed-fact discipline: selection/order is allowed; changed claims are rejected.
 * Token check is shared, exact rendering additionally protects polarity and scope. */
export function checkAnswer(snapshot: Snapshot, raw: unknown) {
  const parsed = AnswerSchema.safeParse(raw)
  const facts = capitalFacts(snapshot)
  if (!parsed.success) return false
  const byId = new Map(facts.map((f) => [f.id, f]))
  const used = new Set<string>()
  for (const sentence of parsed.data.sentences) {
    if (!copyAllowed(sentence.text) || sentence.citations.some((id) => !byId.has(id))) return false
    const cited = sentence.citations.map((id) => byId.get(id)!)
    const expected = cited.map((f) => f.text).join(' ')
    const tokens = loadBearingTokens(expected)
    if (
      [...loadBearingTokens(sentence.text)].some((t) => !tokens.has(t)) ||
      sentence.text !== expected
    )
      return false
    sentence.citations.forEach((id) => used.add(id))
  }
  return facts
    .filter((f) => f.category === 'risk' || f.category === 'exit')
    .every((f) => used.has(f.id))
}
export function answer(snapshot: Snapshot, question: string, provider?: Provider) {
  const facts = capitalFacts(snapshot)
  const priority = /earn/i.test(question)
    ? 'earns'
    : /out|stuck|exit/i.test(question)
    ? 'exit'
    : 'what'
  // No network-capable provider interface. Recorded output is data only.
  if (
    provider &&
    ['fixture', 'recorded'].includes(provider.kind) &&
    checkAnswer(snapshot, provider.output)
  )
    return { ...AnswerSchema.parse(provider.output), fallback: false }
  const ordered = [...facts].sort(
    (a, b) => Number(b.category === priority) - Number(a.category === priority),
  )
  return {
    sentences: ordered
      .filter((f) => copyAllowed(f.text))
      .map((f) => ({ text: f.text, citations: [f.id] })),
    fallback: true,
  }
}
