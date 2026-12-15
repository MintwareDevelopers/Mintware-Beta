import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpsStore } from './store'

describe('OpsStore on Vercel', () => {
  afterEach(() => { vi.unstubAllEnvs() })
  it('refuses a durable local store', () => {
    vi.stubEnv('VERCEL', '1')
    expect(() => new OpsStore('tmp/agentic-onboarding')).toThrow('local_agentic_store_unavailable_on_vercel')
  })
  it('allows per-invocation skill scratch for the serverless supervisor', () => {
    vi.stubEnv('VERCEL', '1')
    expect(new OpsStore('/tmp/mintware-supervisor-x/skills/base-engine/ops', { scratch: true }).root)
      .toBe('/tmp/mintware-supervisor-x/skills/base-engine/ops')
  })
  it('is unaffected off Vercel', () => {
    vi.stubEnv('VERCEL', '')
    expect(() => new OpsStore('tmp/x')).not.toThrow()
  })
})
