import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { ExtractionSchema, type Extraction } from './dossier/schema'
import { DOSSIER_PROMPT, PROMPT_VERSION } from './prompts/dossier'
import { SourceSchema, type Source } from './sources'
export const MODEL = 'claude-opus-5-5'
// USD / million tokens == microUSD / token. Standard speed, five-minute writes.
// https://platform.claude.com/docs/en/about-claude/pricing (2026-12-10)
export const PRICES: Record<string, { input: number; output: number; read: number; write: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, read: .2, write: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, read: .1, write: 2.5 },
  'claude-opus-4-8': { input: 5, output: 25, read: .5, write: 6.25 },
}
export type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }
export function priceUsage(model: string, usage: Usage) {
  const p = PRICES[model]
  const tokens = [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens ?? 0, usage.cache_creation_input_tokens ?? 0]
  if (tokens.some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error('invalid_usage')
  if (!p) return null
  return Math.ceil(tokens[0]*p.input + tokens[1]*p.output + tokens[2]*p.read + tokens[3]*p.write)
}
export type ModelResult = { output: Extraction; provider: 'deterministic' | 'anthropic'; model: string; promptVersion: string;
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costMicrousd: number | null; pricingStatus?: 'pricing_unknown' }
export class ModelResponseError extends Error {
  constructor(message: string, readonly usage: Omit<ModelResult, 'output' | 'provider' | 'promptVersion' | 'model'>) { super(message) }
}
export interface DossierProvider { extract(sources: Source[]): Promise<ModelResult> }
export const unavailableProvider: DossierProvider = { async extract() { throw new Error('provider_unavailable') } }
export function fixtureProvider(output: unknown): DossierProvider {
  return { async extract() { return { output: ExtractionSchema.parse(structuredClone(output)), provider: 'deterministic', model: 'fixture', promptVersion: PROMPT_VERSION,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicrousd: 0 } } }
}
/** Explicit operator opt-in; never construct from a route or CI. Only this module imports the SDK. */
export function anthropicProvider(options: { approvedLiveRun: boolean; apiKey?: string }): DossierProvider {
  if (!options.approvedLiveRun || process.env.CI) return unavailableProvider
  if (typeof window !== 'undefined') throw new Error('server_only')
  const client = new Anthropic({ apiKey: options.apiKey, maxRetries: 0, timeout: 180_000 })
  return { async extract(sources) {
    const data = sources.map(s => SourceSchema.parse(s))
    if (!data.length || JSON.stringify(data).length > 300_000) throw new Error('source_budget_exceeded')
    const format = zodOutputFormat(ExtractionSchema)
    const message = await client.beta.messages.stream({
      model: MODEL, max_tokens: 6000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'high', format: { type: format.type, schema: format.schema } },
      system: [{ type: 'text', text: `${DOSSIER_PROMPT}\nSchema: ${JSON.stringify(format.schema)}`, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: JSON.stringify({ documents: data }) }],
    }).finalMessage()
    const iterations = message.usage.iterations?.length ? message.usage.iterations : [{ ...message.usage, model: message.model }]
    const usage: Omit<ModelResult, 'output' | 'provider' | 'promptVersion' | 'model'> = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicrousd: 0 }
    for (const iteration of iterations) {
      usage.inputTokens += iteration.input_tokens; usage.outputTokens += iteration.output_tokens
      usage.cacheReadTokens += iteration.cache_read_input_tokens ?? 0; usage.cacheWriteTokens += iteration.cache_creation_input_tokens ?? 0
      const cost = priceUsage('model' in iteration && typeof iteration.model === 'string' ? iteration.model : message.model, iteration)
      if (cost === null) { usage.costMicrousd = null; usage.pricingStatus = 'pricing_unknown' }
      else if (usage.costMicrousd !== null) usage.costMicrousd += cost
    }
    // Usage is retained even for refusals/truncation; no content is read until this check.
    if (message.stop_reason !== 'end_turn') throw new ModelResponseError(`model_${message.stop_reason ?? 'incomplete'}`, usage)
    const last = iterations.at(-1)
    const servedModel = last && 'model' in last && typeof last.model === 'string' ? last.model : message.model
    const text = message.content.filter(b => b.type === 'text').map(b => b.text).join('')
    try {
      return { output: ExtractionSchema.parse(JSON.parse(text)), provider: 'anthropic', model: servedModel, promptVersion: PROMPT_VERSION, ...usage }
    } catch { throw new ModelResponseError('invalid_model_output', usage) }
  } }
}

/** Launch uses the same gateway boundary; this ticket intentionally exposes only an offline provider. */
export interface LaunchProvider {
  propose(input: { dossier: import('./domain').AssetVersion; facts: import('./launch/facts').LaunchFacts; guidance?: string }): Promise<unknown>
}
export function launchFixtureProvider(output: unknown): LaunchProvider {
  return { async propose() { return structuredClone(output) } }
}
