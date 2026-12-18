// December 2026 self-audit — offchain-money area proofs of concept.
// Every `expect` below states the SAFE behaviour; a failing assertion reproduces the finding.
// No network, no keys from env: wallets are generated in-process and every chain/DB effect is faked.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { toFunctionSelector, toHex } from 'viem'

const m = vi.hoisted(() => ({
  writerCalls: [] as Array<Record<string, unknown>>,
  writerStatus: 'reverted' as 'success' | 'reverted',
  score: vi.fn(async () => ({ score: 1 })),
  publish: vi.fn(),
  db: null as any,
  spendError: false,
}))

vi.mock('@/lib/web2/routeHandler', () => ({
  createHandler: (fn: any) => (req: any) => fn(req, {
    json: (data: unknown, status = 200) => ({ status, data, headers: new Map() }),
    log: { info() {}, warn() {}, error() {} },
    supabase: {},
  }),
}))
vi.mock('@/lib/attribution/serverScore', () => ({ getServerLegacyScore: m.score }))
vi.mock('@/lib/x402/settleLog', () => ({ logSettleEvent: () => {} }))
vi.mock('@/lib/web3/onchainPublisher', () => ({ publishDistribution: m.publish }))
vi.mock('@/lib/web2/supabase', () => ({
  createSupabaseServiceClient: () => m.db,
  getServiceClient: () => ({
    from: () => {
      const q: any = {
        select: () => q, eq: () => q, neq: () => q,
        gte: async () => (m.spendError ? { data: null, error: { message: 'statement timeout' } } : { data: [], error: null }),
      }
      return q
    },
  }),
}))
vi.mock('@/lib/x402/config', async (orig) => {
  const real = await orig<typeof import('@/lib/x402/config')>()
  const { DirectFacilitator } = await import('@/lib/x402/directFacilitator')
  const { directSettler } = await import('@/lib/x402/directSettler')
  const writer = { submit: async (i: Record<string, unknown>) => { m.writerCalls.push(i); return { txHash: `0x${'ab'.repeat(32)}` as `0x${string}`, status: m.writerStatus } } }
  return {
    ...real,
    supportedNetworks: () => ['base-sepolia'],
    defaultPayTo: () => '0x00000000000000000000000000000000000000aa',
    getFacilitator: () => new DirectFacilitator({ supportedNetworks: ['base-sepolia'], settler: directSettler({ writer }) }),
  }
})

import { USDC_BY_NETWORK } from '@/lib/x402/config'
import { EIP3009_TRANSFER_TYPES } from '@/lib/x402/verifyAuthorization'
import { DirectFacilitator } from '@/lib/x402/directFacilitator'
import { directSettler } from '@/lib/x402/directSettler'
import { GET as scoreGET } from '@/app/api/x402/score/route'
import { POST as scoresPOST } from '@/app/api/x402/scores/route'
import { publishUniversalEpochToDistributor } from '@/lib/rewards/universal/distributionBridge'
import { fakeBridgeDb } from '@/lib/rewards/universal/fakeBridgeDb.testutil'
import { buildDepositCall } from '@/lib/cards/sweep'
import { YIELD_VAULT_ABI } from '@/lib/web3/artifacts/mintwareYieldVault'
import { spentTodayAtomic } from '@/lib/treasury/spendLog'

const PAY_TO = '0x00000000000000000000000000000000000000aa'

async function signAuth(opts: { value: bigint; network?: string; asset?: string; to?: string }) {
  const account = privateKeyToAccount(generatePrivateKey()) // throwaway, unfunded test wallet
  const network = opts.network ?? 'base-sepolia'
  const domain = {
    name: network === 'base' ? 'USD Coin' : 'USDC', version: '2', chainId: network === 'base' ? 8453 : 84532,
    verifyingContract: (opts.asset ?? USDC_BY_NETWORK[network]) as `0x${string}`,
  }
  const now = Math.floor(Date.now() / 1000)
  const authorization = {
    from: account.address, to: (opts.to ?? PAY_TO) as `0x${string}`, value: opts.value,
    validAfter: 0n, validBefore: BigInt(now + 600), nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
  }
  const signature = await account.signTypedData({ domain, types: EIP3009_TRANSFER_TYPES, primaryType: 'TransferWithAuthorization', message: authorization })
  const payload = {
    x402Version: 2, scheme: 'exact' as const, network,
    payload: { signature, authorization: { ...authorization, value: authorization.value.toString(), validAfter: '0', validBefore: authorization.validBefore.toString() } },
  }
  return { payload, header: Buffer.from(JSON.stringify(payload)).toString('base64') }
}

const req = (url: string, header?: string, body?: unknown) => ({
  url, headers: new Headers(header ? { 'payment-signature': header } : {}),
  json: async () => body,
}) as any

beforeEach(() => {
  m.writerCalls.length = 0
  m.writerStatus = 'reverted'
  m.score.mockClear()
  m.publish.mockReset()
  m.spendError = false
})

describe('OFFCHAIN-MONEY-01: x402 serves paid resources from an unspent, replayable, unfunded authorization', () => {
  it('one signed authorization from an unfunded wallet must not buy the resource twice', async () => {
    const { header } = await signAuth({ value: 10_000n })
    const url = 'https://seller.test/api/x402/score?address=0x0000000000000000000000000000000000000001'
    const first = await scoreGET(req(url, header))
    const second = await scoreGET(req(url, header))
    await new Promise((r) => setTimeout(r, 0))
    // Both settlement attempts revert (no USDC / nonce already used) …
    expect(m.writerCalls.length).toBe(2)
    // … yet the resource was served both times. Safe behaviour: at most one paid response.
    const served = [first, second].filter((r: any) => r.status === 200 && r.data.paid === true).length
    expect(served).toBeLessThanOrEqual(1)
  })
})

describe('OFFCHAIN-MONEY-02: batch score price is a maximum, not an amount', () => {
  it('a 1-atomic-unit authorization must not buy 50 paid lookups', async () => {
    const { header } = await signAuth({ value: 1n })
    const addresses = Array.from({ length: 50 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`)
    const res: any = await scoresPOST(req('https://seller.test/api/x402/scores', header, { addresses }))
    expect(res.data.priceAtomic).toBe('500000')
    // Safe behaviour: anything below priceAtomic is a 402.
    expect(res.status).toBe(402)
  })
})

describe('OFFCHAIN-MONEY-03: public /api/x402/settle relays caller-chosen transfers with the root seat paying gas', () => {
  it('settle must reject a network outside the supported list and a non-USDC asset', async () => {
    const writer = { submit: vi.fn(async () => ({ txHash: `0x${'cd'.repeat(32)}` as `0x${string}`, status: 'reverted' as const })) }
    const facilitator = new DirectFacilitator({ supportedNetworks: ['base-sepolia'], settler: directSettler({ writer }) })
    const attackerContract = '0x000000000000000000000000000000000000dEaD'
    const attackerPayTo = '0x00000000000000000000000000000000000000bb'
    const { payload } = await signAuth({ value: 1n, network: 'base', asset: attackerContract, to: attackerPayTo })
    // Every field of the requirements is attacker-supplied in POST /api/x402/settle.
    const reqs = {
      scheme: 'exact' as const, network: 'base', maxAmountRequired: '1', asset: attackerContract, payTo: attackerPayTo,
      resource: 'x', nonce: 'x', validUntil: Math.floor(Date.now() / 1000) + 600,
    }
    await facilitator.settle(reqs, payload)
    // Safe behaviour: no broadcast for an unsupported mainnet network / arbitrary contract.
    expect(writer.submit).not.toHaveBeenCalled()
  })

  it('the settle route is unauthenticated and unthrottled (static)', () => {
    const src = readFileSync('app/api/x402/settle/route.ts', 'utf8')
    expect(src).toContain("{ auth: 'none' }")
    expect(src).not.toMatch(/rateLimit/)
  })
})

// Minimal stateful Supabase fake for the universal distribution bridge.
// Shared in-memory tables (also used by the bridge's own regression tests). The failure is injected on the
// write that follows signing — the exact lost write the finding describes.
function bridgeDb(opts: { failEpochUpdateOnce: boolean }) {
  const db = fakeBridgeDb({
    epochs: [{
      id: 'epoch-1', chain_id: 84532, pool_id: '0xpool', trade_count: 1, epoch_start: 's', epoch_end: 'e',
      total_allocated_usd: 5, merkle_root: `0x${'aa'.repeat(32)}`, total_usdc_wei: '5000000', tree_json: {},
      distribution_id: null, status: 'published',
    }],
    allocations: [{ epoch_id: 'epoch-1', recipient: '0x' + '1'.repeat(40), recipient_type: 'trader', amount_usd: 5,
      amount_usdc_wei: '5000000', merkle_proof: [], included_in_merkle: true }],
  })
  if (opts.failEpochUpdateOnce) db.failNextUpdate((table, _op, patch) => table === 'universal_reward_epochs' && 'published_at' in patch)
  return db
}

describe('OFFCHAIN-MONEY-04: universal bridge re-signs one Merkle root under a second epoch after a lost write', () => {
  it('a retry after the post-sign epoch update fails must not sign the same root for another epoch number', async () => {
    vi.stubEnv('UNIVERSAL_DISTRIBUTOR_ADDRESS', '0x2222000000000000000000000000000000000022')
    vi.stubEnv('UNIVERSAL_SETTLEMENT_REWARD_CHAIN', 'evm')
    const db = bridgeDb({ failEpochUpdateOnce: true })
    m.db = db.client
    // Like the real publisher: sign, then record the signature on the distribution row.
    m.publish.mockImplementation(async (p: { distribution_db_id: string }) => {
      Object.assign(db.tables.distributions.find((d) => d.id === p.distribution_db_id)!, { status: 'published' })
      return { oracle_signature: '0xsig' }
    })
    await expect(publishUniversalEpochToDistributor('epoch-1')).rejects.toThrow(/failed to update epoch bridge state/)
    await publishUniversalEpochToDistributor('epoch-1') // next pipeline run (cron) retries the same epoch
    const signed = m.publish.mock.calls.map((c) => ({ epoch: c[0].epoch_number, root: c[0].merkle_root }))
    // Reproduced: [{epoch:1, root:R}, {epoch:2, root:R}] — every leaf becomes claimable under two epochs.
    expect(new Set(signed.map((s) => s.root)).size).toBe(1)
    expect(new Set(signed.map((s) => s.epoch))).toEqual(new Set([1])) // never a second epoch number
    expect(signed.length).toBe(1)
  })
})

describe('OFFCHAIN-MONEY-05: refund sweep targets the org treasury with a selector the vault does not have', () => {
  it('the sweep deposit selector must exist on the single-asset vault the card is funded from', () => {
    const call = buildDepositCall({ vaultAddress: '0x' + '1'.repeat(40), assetsAtomic: 1n, minShares: 0n, to: '0x' + '2'.repeat(40) })
    const selector = call.data.slice(0, 10)
    const vaultSelectors = (YIELD_VAULT_ABI as readonly any[]).filter((x) => x.type === 'function').map((f) => toFunctionSelector(f))
    expect(vaultSelectors).toContain(selector)
  })

  it('the webhook sweep must use the card funding vault, not the org treasury vault (static)', () => {
    const src = readFileSync('app/api/cards/bridge/webhook/route.ts', 'utf8')
    const sweepBlock = src.slice(src.indexOf('sweep: async'), src.indexOf('log: (m, meta)'))
    expect(sweepBlock).toContain('card_funding_vault_address')
  })
})

describe('OFFCHAIN-MONEY-06: Bridge go-live writes a card state the schema rejects and refill would refuse', () => {
  it('the go-live state must be one the org_cards CHECK and the refill gate accept', () => {
    const route = readFileSync('app/api/orgs/[id]/cards/bridge/onboard/route.ts', 'utf8')
    const goLiveState = /state: '([a-zA-Z]+)'/.exec(route)?.[1]
    const schema = readFileSync('supabase/migrations/20260819000004_org_card_accounts.sql', 'utf8')
    const allowed = /state IN \(([^)]*)\)/.exec(schema)![1].split(',').map((s) => s.trim().replace(/'/g, ''))
    expect(goLiveState).toBe('live')
    expect(allowed).toContain(goLiveState)
    // bufferRefill.ts:388 only lets cron/reactive refills through when state === 'OPEN'.
    expect(goLiveState).toBe('OPEN')
  })
})

describe('OFFCHAIN-MONEY-07: treasury pay daily cap fails open on a ledger read error', () => {
  it('an unreadable ledger must not count as zero spent today', async () => {
    m.spendError = true
    const spent = await spentTodayAtomic('org-1', '0x' + '3'.repeat(40))
    // Safe behaviour: throw / refuse; reproduced: returns 0n so a capped role passes withinDailyCap.
    expect(spent).not.toBe(0n)
  })
})
