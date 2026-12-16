import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const built: string[][] = []
vi.mock('@privy-io/server-auth', () => ({
  PrivyClient: class {
    constructor(id: string, secret: string) { built.push([id, secret]) }
    verifyAuthToken = async () => ({ userId: 'did:privy:1' })
    getUser = async () => { if (built.at(-1)?.[1] === 'wrong') throw new Error('Invalid app ID or app secret.'); return { linkedAccounts: [{ type: 'wallet', address: '0xABC' }] } }
  },
}))

async function verify(env: Record<string, string>) {
  for (const key of ['NEXT_PUBLIC_PRIVY_APP_ID', 'PRIVY_APP_ID', 'PRIVY_APP_SECRET', 'PRIVY_LOGIN_APP_SECRET'])
    vi.stubEnv(key, env[key] ?? '')
  vi.resetModules()
  return (await import('./session')).verifyPrivySession('token')
}

describe('verifyPrivySession credentials', () => {
  beforeEach(() => { built.length = 0 })
  afterEach(() => vi.unstubAllEnvs())

  it('uses the login app secret when logins and server wallets are different Privy apps', async () => {
    const session = await verify({ NEXT_PUBLIC_PRIVY_APP_ID: 'login', PRIVY_APP_ID: 'server', PRIVY_APP_SECRET: 's', PRIVY_LOGIN_APP_SECRET: 'l' })
    expect(session?.walletAddresses).toEqual(['0xabc'])
    expect(built).toEqual([['login', 'l']])
  })
  it('never pairs the login app with another app\'s secret', async () => {
    expect(await verify({ NEXT_PUBLIC_PRIVY_APP_ID: 'login', PRIVY_APP_ID: 'server', PRIVY_APP_SECRET: 's' })).toBeNull()
    expect(built).toEqual([])
  })
  it('logs which step failed and why, without the token', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await verify({ NEXT_PUBLIC_PRIVY_APP_ID: 'login', PRIVY_LOGIN_APP_SECRET: 'wrong' })).toBeNull()
    expect(warn).toHaveBeenCalledExactlyOnceWith('[auth] session check failed at user lookup: Invalid app ID or app secret.')
    warn.mockRestore()
  })
  it('keeps using PRIVY_APP_SECRET when there is one app', async () => {
    await verify({ NEXT_PUBLIC_PRIVY_APP_ID: 'one', PRIVY_APP_ID: 'one', PRIVY_APP_SECRET: 's' })
    await verify({ NEXT_PUBLIC_PRIVY_APP_ID: 'one', PRIVY_APP_SECRET: 's' })
    expect(built).toEqual([['one', 's'], ['one', 's']])
  })
})
