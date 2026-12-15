import { expect, it, vi } from 'vitest'
import { open } from 'node:fs/promises'
vi.mock('node:fs/promises', async importOriginal => ({...await importOriginal<typeof import('node:fs/promises')>(),open:vi.fn()}))
import { OpsStore } from './store'

it('does not misreport filesystem errors as another running cycle', async () => {
  const store = new OpsStore('/unused')
  vi.spyOn(store,'init').mockResolvedValue()
  const error = Object.assign(new Error('private path'),{code:'EROFS'})
  vi.mocked(open).mockRejectedValue(error)
  try {
    await expect(store.lock('key')).rejects.toBe(error)
    vi.mocked(open).mockRejectedValue(Object.assign(new Error('existing'),{code:'EEXIST'}))
    await expect(store.lock('key')).rejects.toThrow('cycle_locked_manual_recovery_required')
  } finally {vi.restoreAllMocks()}
})
