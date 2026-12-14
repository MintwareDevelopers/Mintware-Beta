import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ readFile: vi.fn(), verify: vi.fn() }))
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: mocks.verify }))
import { localActor, localGuards, localReviewSession } from './session'
import { authenticateAssetActor } from '../access'
const session = { databaseUrl: 'postgresql://postgres:secret@127.0.0.1:55432/postgres', nonce: '11111111-1111-4111-8111-111111111111', pid: process.pid }
const env: NodeJS.ProcessEnv = { NODE_ENV: 'development', AGENTIC_LOCAL_REVIEW: 'true', AGENTIC_LOCAL_REVIEW_DATABASE_URL: session.databaseUrl }
beforeEach(() => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  mocks.readFile.mockResolvedValue(JSON.stringify(session))
  mocks.verify.mockResolvedValue(null)
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks() })
it('enables only localhost and 127.0.0.1 with the launcher database', async () => {
  for (const host of ['localhost', 'localhost:3010', '127.0.0.1:3010']) {
    expect(localGuards(host, session, env)).toBe(true)
    expect(await authenticateAssetActor('', '', host)).toBe(localActor)
  }
  expect(mocks.verify).not.toHaveBeenCalled()
})
describe('fail-closed local guards', () => {
  it.each(['production', 'test', ''])('rejects NODE_ENV %s', async mode => {
    vi.stubEnv('NODE_ENV', mode)
    expect(await localReviewSession('localhost')).toBeNull()
    await expect(authenticateAssetActor('', '', 'localhost')).rejects.toThrow()
  })
  it.each(['false', 'TRUE', ''])('rejects flag %s', async flag => {
    vi.stubEnv('AGENTIC_LOCAL_REVIEW', flag)
    expect(await localReviewSession('localhost')).toBeNull()
  })
  it.each([undefined, '', 'evil.test', 'localhost.evil.test', 'localhost@evil.test', '127.1', '[::1]', 'localhost/path', 'localhost:65536', 'localhost:3010,evil.test'])('rejects host %s', async host => {
    expect(await localReviewSession(host)).toBeNull()
  })
  it.each(['postgresql://postgres:secret@evil.test:55432/postgres', 'postgresql://postgres:secret@localhost:55432/postgres', 'postgresql://postgres:secret@127.0.0.1:55432/remote', 'postgresql://postgres:secret@127.0.0.1:55432/postgres?host=evil.test', 'https://127.0.0.1:55432/postgres'])('rejects unsafe database %s even if manifest matches', url => {
    expect(localGuards('localhost', { ...session, databaseUrl: url }, { ...env, AGENTIC_LOCAL_REVIEW_DATABASE_URL: url })).toBe(false)
  })
  it('rejects a different local database, missing/malformed manifest and dead launcher', async () => {
    vi.stubEnv('AGENTIC_LOCAL_REVIEW_DATABASE_URL', session.databaseUrl.replace('55432', '55433'))
    expect(await localReviewSession('localhost')).toBeNull()
    vi.stubEnv('AGENTIC_LOCAL_REVIEW_DATABASE_URL', session.databaseUrl)
    mocks.readFile.mockRejectedValueOnce(Error('ENOENT')).mockResolvedValueOnce('{}')
    expect(await localReviewSession('localhost')).toBeNull()
    expect(await localReviewSession('localhost')).toBeNull()
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Error('ESRCH') })
    expect(await localReviewSession('localhost')).toBeNull()
  })
})
it('keeps normal Privy authentication and linked-wallet validation when any guard fails', async () => {
  const wallet = `0x${'a'.repeat(40)}`
  mocks.verify.mockResolvedValue({ walletAddresses: [wallet] })
  expect(await authenticateAssetActor('real-token', wallet)).toBe(wallet)
  expect(await authenticateAssetActor('real-token', wallet, 'evil.test')).toBe(wallet)
  vi.stubEnv('NODE_ENV', 'production')
  expect(await authenticateAssetActor('real-token', wallet, 'localhost')).toBe(wallet)
  expect(mocks.verify).toHaveBeenCalledTimes(3)
  await expect(authenticateAssetActor('real-token', localActor, 'localhost')).rejects.toThrow('Asset access denied')
})
