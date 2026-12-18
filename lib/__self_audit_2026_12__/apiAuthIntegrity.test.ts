// Self-audit 2026-12 (api-auth) — integrity PoCs against the real route modules with an in-memory DB.
//
// API-AUTH-04: unsigned POST /api/auth/connect lets anyone refresh ANY wallet's last_seen_at and flip that
//              wallet's pending referral to active. /api/referral/apply rejects a referrer seen in the last
//              24 h, so a third party can keep a victim referrer permanently "too new".
// API-AUTH-06: a self-registered agent inflates its public leaderboard score to the interpretability cap by
//              submitting random "MWP hashes".
// API-AUTH-07: the deck / data-room / V2 password endpoints have no attempt limit.
// API-AUTH-03: unhandled errors (and two explicit `detail`/`errorReason` paths) echo viem's message, which
//              embeds the RPC URL, to unauthenticated callers.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { HttpRequestError } from 'viem'
import { fakeDb } from './apiAuthFakeDb'
import { buildAgentMwpMessage, buildAgentRegisterMessage, buildReferralApplyMessage } from '@/lib/web3/signedActionMessages'

const db = vi.hoisted(() => ({ current: null as null | { client: unknown } }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => db.current!.client }))
vi.mock('@/lib/rewards/eas', () => ({ attestReferral: async () => null }))

const json = (url: string, body: unknown) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('API-AUTH-04 unsigned connect griefs a referrer and flips referral status', () => {
  let state: ReturnType<typeof fakeDb>
  beforeEach(() => {
    state = fakeDb({ wallet_profiles: ['address'] })
    db.current = state
  })

  it('a stranger blocks referrals to a victim by pinging connect with the victim address', async () => {
    const { POST: connect } = await import('@/app/api/(rewards)/auth/connect/route')
    const { POST: apply } = await import('@/app/api/(rewards)/referral/apply/route')
    const victim = '0x' + 'ab'.repeat(20)
    state.tables.wallet_profiles = [{ address: victim, ref_code: 'victim', last_seen_at: new Date(Date.now() - 3 * 864e5).toISOString() }]

    const referee = privateKeyToAccount(generatePrivateKey())
    const signedApply = async () => {
      const issuedAt = Date.now()
      const authMessage = buildReferralApplyMessage({ referred: referee.address.toLowerCase(), refCode: 'victim', issuedAt })
      return json('http://x/api/referral/apply', { referred: referee.address, ref_code: 'victim', authMessage, authSignature: await referee.signMessage({ message: authMessage }), issuedAt })
    }

    // Attacker: no signature, victim's address.
    const r = await connect(json('http://x/api/auth/connect', { address: victim }) as never)
    expect(r.status).toBe(200)

    const res = await (await apply(await signedApply() as never)).json()
    expect(res).toMatchObject({ applied: false, skip_reason: 'referrer_too_new' })
  })

  it('a stranger flips another wallet\'s pending referral to active (no signature)', async () => {
    const { POST: connect } = await import('@/app/api/(rewards)/auth/connect/route')
    const referred = '0x' + 'cd'.repeat(20)
    state.tables.wallet_profiles = [{ address: referred, ref_code: 'mw_cdcdcd', last_seen_at: null }]
    state.tables.referral_records = [{ referrer: '0x' + 'ef'.repeat(20), referred, status: 'pending' }]
    await connect(json('http://x/api/auth/connect', { address: referred }) as never)
    expect(state.tables.referral_records[0].status).toBe('active')
  })
})

describe('API-AUTH-06 self-registered agent inflates its leaderboard score', () => {
  it('ten random MWP hashes take interpretability from 0 to the 500 cap', async () => {
    const state = fakeDb({ ai_agent_mwp_hashes: ['mwp_hash'] })
    db.current = state
    const { POST: register } = await import('@/app/api/(web3)/agents/register/route')
    const { POST: mwp } = await import('@/app/api/(web3)/agents/mwp/route')
    const agent = privateKeyToAccount(generatePrivateKey())
    const address = agent.address.toLowerCase()

    let issuedAt = Date.now()
    let authMessage = buildAgentRegisterMessage({ address, issuedAt, erc8004TokenId: 37297, agentName: 'Mintware' })
    const reg = await register(json('http://x', { address, issuedAt, erc8004TokenId: 37297, agentName: 'Mintware', authMessage, authSignature: await agent.signMessage({ message: authMessage }) }) as never)
    expect(reg.status).toBe(200) // claims Mintware's own ERC-8004 id #37297 and name — nothing checks the token

    for (let i = 0; i < 10; i++) {
      issuedAt = Date.now() + i
      const mwpHash = '0x' + i.toString(16).padStart(64, '0')
      authMessage = buildAgentMwpMessage({ address, mwpHash, issuedAt })
      const r = await mwp(json('http://x', { address, mwpHash, issuedAt, authMessage, authSignature: await agent.signMessage({ message: authMessage }) }) as never)
      expect(r.status).toBe(200)
    }
    const score = state.tables.ai_agent_scores.find((r) => r.address === address)!
    expect(score.interpretability).toBe(500)
    expect(state.tables.ai_agent_profiles[0].erc8004_token_id).toBe(37297)
  })
})

describe('API-AUTH-07 password gates have no attempt limit', () => {
  it('300 wrong guesses at /api/deck/unlock all get 401, never 429', async () => {
    vi.resetModules()
    process.env.DECK_PASSWORD = 'not-a-real-password'
    const { POST } = await import('@/app/api/deck/unlock/route')
    const statuses = new Set<number>()
    for (let i = 0; i < 300; i++) statuses.add((await POST(json('http://x', { password: `guess${i}` }) as never)).status)
    expect([...statuses]).toEqual([401])
    delete process.env.DECK_PASSWORD
  })
})

describe('API-AUTH-03 RPC URL echoed in error responses', () => {
  const url = 'https://rpc.example.invalid/v2/PROVIDER_KEY_PLACEHOLDER'
  it('createHandler returns the thrown viem message (incl. URL) to the caller', async () => {
    const { createHandler } = await import('@/lib/web2/routeHandler')
    const h = createHandler(async () => { throw new HttpRequestError({ url, status: 500 }) })
    const body = await (await h(new Request('http://x') as never)).json()
    expect(body.code).toBe('INTERNAL_ERROR')
    expect(body.error).toContain('PROVIDER_KEY_PLACEHOLDER')
  })

  it('directSettler returns transfer_failed:<message incl. URL> to /api/x402/settle callers', async () => {
    const { directSettler } = await import('@/lib/x402/directSettler')
    const { EIP3009_TRANSFER_TYPES, usdcDomainFor } = await import('@/lib/x402/verifyAuthorization')
    const acct = privateKeyToAccount(generatePrivateKey())
    const now = Math.floor(Date.now() / 1000)
    const payTo = '0x000000000000000000000000000000000000beef'
    const auth = { from: acct.address, to: payTo, value: '1', validAfter: String(now - 5), validBefore: String(now + 600), nonce: '0x' + '33'.repeat(32) }
    const signature = await acct.signTypedData({ domain: usdcDomainFor('base-sepolia')!, types: EIP3009_TRANSFER_TYPES, primaryType: 'TransferWithAuthorization',
      message: { from: acct.address, to: payTo, value: 1n, validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: auth.nonce as `0x${string}` } })
    const s = directSettler({ writer: { submit: async () => { throw new HttpRequestError({ url, status: 502 }) } } })
    const r = await s.settle({
      reqs: { scheme: 'exact', network: 'base-sepolia', maxAmountRequired: '1', asset: '', payTo, resource: 'x', nonce: 'x', validUntil: now + 600 },
      payload: { x402Version: 2, scheme: 'exact', network: 'base-sepolia', payload: { signature, authorization: auth } },
    } as never)
    expect(r.success).toBe(false)
    expect(r.errorReason).toContain('PROVIDER_KEY_PLACEHOLDER')
  })
})
