import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inviteIdFromKey, inviteKey } from './inviteKey'

const id = '0a1b2c3d-1111-4222-8333-444455556666', other = '0a1b2c3d-1111-4222-8333-444455556667'
beforeEach(() => vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key'))
afterEach(() => vi.unstubAllEnvs())

it('accepts only the key issued for that invite', () => {
  expect(inviteIdFromKey(inviteKey(id))).toBe(id)
  expect(inviteIdFromKey(`${other}.${inviteKey(id).split('.')[1]}`)).toBeNull()
  for (const bad of [undefined, '', id, `${id}.`, `${id}.${'0'.repeat(64)}`, `${inviteKey(id)}.x`, 'someone@team.xyz']) expect(inviteIdFromKey(bad)).toBeNull()
})
it('voids keys when the signing key changes, and never signs without one', () => {
  const key = inviteKey(id)
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'rotated')
  expect(inviteIdFromKey(key)).toBeNull()
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '')
  expect(() => inviteKey(id)).toThrow()
})
