import { z } from 'zod/v4'
import { forbiddenCheck, loadBearingTokens } from '../journey/faithful'
import { renderFact, type RenderedFact } from './render'
import type { Fact } from './schema'
import { composerPrompt, COMPOSER_PROMPT_VERSION } from '../prompts/journey'

export const CompositionSchema = z.object({ sections: z.array(z.object({
  heading: z.string().min(1).max(120),
  items: z.array(z.union([z.string().min(1).max(100), z.object({ connector: z.string().min(1).max(120) }).strict()])).max(100),
}).strict()).max(20) }).strict()
export type Composition = z.infer<typeof CompositionSchema>
export const compositionJsonSchema = z.toJSONSchema(CompositionSchema)
export type ComposerInput = { prompt: string; intent: string; facts: RenderedFact[] }
export interface ComposerProvider { compose(input: ComposerInput): Promise<unknown> }
// Closed neutral phrases also prevent lowercase names and novel factual claims escaping token detection.
export const framing = [
  'Overview', 'What you own', 'Who is involved', 'Who can participate', 'Getting out',
  'Costs and timing', 'Issuer powers', 'Pricing', 'Open questions', 'More details',
  'Here are the details.', 'Consider these details together.', 'Next, the details.',
] as const
export function checkFraming(text: string): boolean {
  return text.length <= 120 && forbiddenCheck(text, '') && loadBearingTokens(text.toLowerCase()).size === 0
    && !/\b(?:not|no|never|cannot|only|except|unless|excluding|restricted|without|all|every)\b/i.test(text)
    && framing.some(phrase => phrase.toLowerCase() === text.toLowerCase())
}
export type Section = { heading: string; items: ({ fact: RenderedFact } | { connector: string })[] }
export function isSafetyFact(fact: Fact) {
  return fact.status !== 'stated' || ['eligibility', 'redemption', 'transferRestrictions'].includes(fact.field)
    || ['eligible_holders', 'excluded_jurisdictions', 'redemption_route', 'issuer_powers', 'minimum', 'fee', 'timing'].includes(fact.type)
}

export async function compose(facts: Fact[], intent: string, provider: ComposerProvider) {
  const rendered = facts.map(renderFact)
  const byId = new Map(rendered.map(f => [f.factId, f]))
  if (byId.size !== facts.length) throw Error('duplicate_fact_id')
  const rejected: { index: number; reason: string }[] = []
  let raw: unknown
  try { raw = await provider.compose({ prompt: composerPrompt, facts: rendered, intent }) }
  catch { raw = null }
  const parsed = CompositionSchema.safeParse(raw)
  const sections: Section[] = []
  const used = new Set<string>()
  if (!parsed.success) rejected.push({ index: -1, reason: 'schema_or_provider' })
  else for (const [index, section] of parsed.data.sections.entries()) {
    const heading = checkFraming(section.heading) ? section.heading : 'More details'
    if (heading !== section.heading) rejected.push({ index, reason: 'heading' })
    const items: Section['items'] = []
    for (const item of section.items) {
      if (typeof item === 'string') {
        const fact = byId.get(item)
        if (!fact) rejected.push({ index, reason: 'unknown_fact_id' })
        else if (!used.has(item)) { items.push({ fact }); used.add(item) }
      } else if (checkFraming(item.connector)) items.push(item)
      else rejected.push({ index, reason: 'connector' })
    }
    if (items.some(item => 'fact' in item)) sections.push({ heading, items })
  }
  // Both deposit and withdraw need the complete safety set. A failed/empty model shows all facts.
  const missing = facts.filter(f => !used.has(f.factId) && (!used.size || isSafetyFact(f)))
  if (missing.length) sections.push({ heading: 'Also important', items: missing.map(f => ({ fact: byId.get(f.factId)! })) })
  return { promptVersion: COMPOSER_PROMPT_VERSION, sections, rejected }
}
