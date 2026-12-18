// OFFCHAIN-MONEY-10 / -05 (2026-12 self-audit): webhook idempotency must not swallow a retry after a
// transient failure, while genuine duplicates stay no-ops. All I/O is faked; no network or env secrets.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  recorded: new Set<string>(),
  deleteError: null as null | { code: string },
  cardError: null as null | { message: string },
  sync: vi.fn(async () => ({ ok: true })),
  refill: vi.fn(async () => ({ ok: true, refilledAtomic: 1n, breakerTripped: false }) as Record<string, unknown>),
  sweep: vi.fn(async () => ({ ok: true, sweptAtomic: 1n, txHash: '0x01' })),
  orgRow: {} as Record<string, unknown>,
  kind: 'spend' as 'spend' | 'refund',
}))

function fakeSupabase() {
  return {
    from(table: string) {
      if (table === 'bridge_webhook_events') {
        return {
          insert: async ({ event_id }: { event_id: string }) => {
            if (m.recorded.has(event_id)) return { error: { code: '23505' } }
            m.recorded.add(event_id); return { error: null }
          },
          delete: () => ({ eq: async (_c: string, id: string) => { if (!m.deleteError) m.recorded.delete(id); return { error: m.deleteError } } }),
        }
      }
      const q: any = {
        select: () => q, eq: () => q,
        maybeSingle: async () => {
          if (table === 'org_cards') return m.cardError ? { data: null, error: m.cardError } : { data: { id: 'card-1', org_id: 'org-1', member_wallet: `0x${'1'.repeat(40)}` }, error: null }
          if (table === 'orgs') return { data: m.orgRow, error: null }
          if (table === 'card_spend_buffers') return { data: { buffer_balance_atomic: '300', reserved_atomic: '0', buffer_target_atomic: '100', privy_wallet_id: 'w' }, error: null }
          return { data: null, error: null }
        },
      }
      return q
    },
  }
}

vi.mock('@/lib/web2/routeHandler', () => ({
  createHandler: (fn: any) => (req: any) => fn(req, {
    json: (data: unknown, status = 200) => ({ status, data }),
    log: { info() {}, warn() {}, error() {} },
    supabase: fakeSupabase(),
  }),
}))
vi.mock('@/lib/cards/bridge', () => ({ bridgeCardsEnabled: () => true }))
vi.mock('@/lib/cards/sweep', () => ({ bufferSweepEnabled: () => true }))
vi.mock('@/lib/cards/bridgeClient', () => ({
  verifyBridgeWebhook: () => ({ ok: true, event: {} }),
  normalizeBridgeEvent: () => ({ kind: m.kind, providerCardId: 'bc_1', eventId: 'evt_1', amountAtomic: 1n }),
}))
vi.mock('@/lib/org/bufferMonitor', () => ({ syncBufferBalance: m.sync }))
vi.mock('@/lib/org/bufferRefill', () => ({ refillCardBuffer: m.refill }))
vi.mock('@/lib/org/bridgeSweep', () => ({ sweepBufferToVault: m.sweep }))
vi.mock('@/lib/org/walletSigner', () => ({ privySignerFromEnv: () => ({ sendTransaction: vi.fn() }) }))
vi.mock('@/lib/org/cardFundingReader', () => ({ readCardFundingGateway: async () => '0x' + '9'.repeat(40) }))
vi.mock('@/lib/org/treasuryReader', () => ({ rpcForChain: () => 'http://127.0.0.1:1' }))

import { POST } from './route'

const post = () => POST({ text: async () => '{}', headers: new Map() } as any) as unknown as Promise<{ status: number; data: any }>

beforeEach(() => {
  m.recorded.clear(); m.deleteError = null; m.cardError = null; m.kind = 'spend'
  m.sync.mockReset().mockResolvedValue({ ok: true })
  m.refill.mockReset().mockResolvedValue({ ok: true, refilledAtomic: 1n, breakerTripped: false })
  m.sweep.mockReset().mockResolvedValue({ ok: true, sweptAtomic: 1n, txHash: '0x01' })
  m.orgRow = {}
  process.env.BRIDGE_USDC_ADDRESS = '0x' + '5'.repeat(40)
})

describe('Bridge webhook retry semantics (OFFCHAIN-MONEY-10)', () => {
  it('a processed event is recorded and a redelivery is a replay no-op', async () => {
    expect((await post()).status).toBe(200)
    const again = await post()
    expect(again).toMatchObject({ status: 200, data: { reason: 'replay' } })
    expect(m.refill).toHaveBeenCalledTimes(1)
  })

  it('a transient refill read failure releases the id, returns 503, and the retry is processed', async () => {
    m.refill.mockResolvedValueOnce({ ok: false, status: 503, error: 'x', reason: 'read' })
    expect((await post()).status).toBe(503)
    expect(m.recorded.has('evt_1')).toBe(false)
    expect((await post()).status).toBe(200)
    expect(m.refill).toHaveBeenCalledTimes(2)
  })

  it('a failed on-chain resync or a card lookup error is retried', async () => {
    m.sync.mockResolvedValueOnce({ ok: false })
    expect((await post()).status).toBe(503)
    m.cardError = { message: 'timeout' }
    expect((await post()).status).toBe(503)
    expect(m.recorded.size).toBe(0)
  })

  it('a deterministic skip (refill disabled / at target) is acked and stays recorded', async () => {
    m.refill.mockResolvedValueOnce({ ok: false, status: 503, error: 'x', reason: 'disabled' })
    expect((await post()).status).toBe(200)
    m.refill.mockResolvedValueOnce({ ok: false, status: 200, error: 'x', reason: 'at_target' })
    expect((await post()).data.reason).toBe('replay')
  })

  it('a thrown dependency asks for a retry', async () => {
    m.refill.mockRejectedValueOnce(new Error('boom'))
    expect((await post()).status).toBe(503)
    expect(m.recorded.has('evt_1')).toBe(false)
  })
})

describe('refund sweep target (OFFCHAIN-MONEY-05)', () => {
  it('sweeps into the card funding vault, never the treasury vault', async () => {
    m.kind = 'refund'
    m.orgRow = { card_funding_vault_address: '0x' + '7'.repeat(40), card_funding_chain_id: 84532, treasury_vault_address: '0x' + '8'.repeat(40) }
    expect((await post()).data.action).toBe('swept')
    expect(m.sweep).toHaveBeenCalledWith(expect.objectContaining({ vaultAddress: '0x' + '7'.repeat(40) }))
  })

  it('does not sweep when no funding vault is configured (fail closed)', async () => {
    m.kind = 'refund'
    m.orgRow = { treasury_vault_address: '0x' + '8'.repeat(40) }
    const res = await post()
    expect(res.data).toMatchObject({ action: 'sweep_skipped', reason: 'no_funding_vault' })
    expect(m.sweep).not.toHaveBeenCalled()
  })
})
