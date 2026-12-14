import { describe, it, expect, vi } from 'vitest'
import { anthropicProvider, fixtureProvider, priceUsage, unavailableProvider } from './modelGateway'
import { fieldNames } from './dossier/schema'
const mock = vi.hoisted(() => ({ stream: vi.fn() }))
vi.mock('@anthropic-ai/sdk', () => ({ default: class { beta = { messages: { stream: mock.stream } } } }))
const output = Object.fromEntries(fieldNames.map(k => [k,{ status: 'unknown', value: null, citations: [] }]))
const source = { sourceId: 's', url: 'https://example.org', contentHash: `0x${'a'.repeat(64)}`, fetchedAt: new Date().toISOString(), sections: [{ page: 1, text: 'data' }] }
describe('model gateway without network', () => {
  it('has a zero cost fixture and clean disabled provider', async () => {
    expect((await fixtureProvider(output).extract([source])).costMicrousd).toBe(0)
    await expect(unavailableProvider.extract([source])).rejects.toThrow('provider_unavailable')
    await expect(anthropicProvider({ approvedLiveRun: false }).extract([source])).rejects.toThrow('provider_unavailable')
  })
  it('prices independent cache counters and rejects missing prices', () => {
    expect(priceUsage('claude-opus-5-5', { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 })).toBe(646)
    expect(priceUsage('unknown', { input_tokens: 1, output_tokens: 1 })).toBeNull()
  })
  it.each(['refusal','max_tokens','pause_turn','tool_use',null])('rejects stop reason %s before parsing', async stop_reason => {
    vi.stubEnv('CI', '')
    mock.stream.mockReturnValue({ finalMessage: async () => ({ stop_reason, content: null, model:'claude-opus-5-5', usage:{ input_tokens:10,output_tokens:0 } }) })
    await expect(anthropicProvider({ approvedLiveRun: true, apiKey: 'test' }).extract([source])).rejects.toThrow('model_')
    vi.unstubAllEnvs()
  })
  it('uses documented streaming format, stable cache breakpoint and sums fallback usage', async () => {
    vi.stubEnv('CI', '')
    mock.stream.mockReturnValue({ finalMessage: async () => ({ stop_reason: 'end_turn', model: 'claude-opus-5-5', content: [{ type: 'text', text: JSON.stringify(output) }],
      usage: { iterations: [{ model: 'claude-opus-5-5', input_tokens: 10, output_tokens: 5 },{ model: 'claude-sonnet-5-5', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }] } }) })
    const result = await anthropicProvider({ approvedLiveRun: true, apiKey: 'test' }).extract([source])
    expect(result.costMicrousd).toBe(220); expect(result.cacheReadTokens).toBe(100)
    const request = mock.stream.mock.calls.at(-1)![0]
    expect(request.output_config.effort).toBe('high'); expect(request.output_config.format.type).toBe('json_schema')
    expect(request.fallbacks).toBe('default'); expect(request.system[0].cache_control).toEqual({ type: 'ephemeral' })
    expect(request.system[0].text).not.toContain(source.contentHash)
    vi.unstubAllEnvs()
  })
})

it('retains unknown fallback tokens and marks cost unknown', async () => {
  vi.stubEnv('CI', '')
  try {
    mock.stream.mockReturnValue({ finalMessage: async () => ({ stop_reason: 'end_turn', model: 'future-model', content: [{ type: 'text', text: JSON.stringify(output) }], usage: { input_tokens: 123, output_tokens: 45 } }) })
    expect(await anthropicProvider({ approvedLiveRun: true, apiKey: 'test' }).extract([source])).toMatchObject({ inputTokens: 123, outputTokens: 45, costMicrousd: null, pricingStatus: 'pricing_unknown' })
  } finally { vi.unstubAllEnvs() }
})
