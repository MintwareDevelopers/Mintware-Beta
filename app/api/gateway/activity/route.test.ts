import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const db = vi.hoisted(() => ({ rows: [] as unknown[], error: null as { message: string } | null, wallet: '' }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ from: () => { const q = { select: () => q, eq: (_: string, v: string) => { db.wallet = v; return q }, order: () => q, limit: async () => ({ data: db.rows, error: db.error }) }; return q } }) }))
import { GET } from './route'

const ME = '0x' + 'Ab'.repeat(20)
const get = (q: string) => GET(new NextRequest(`http://x/api/gateway/activity${q}`))
beforeEach(() => { db.rows = []; db.error = null; db.wallet = '' })

it('needs a real address', async () => {
  expect((await get('')).status).toBe(400)
  expect((await get('?address=nope')).status).toBe(400)
})
it('returns one wallet’s moves in plain terms, without its address', async () => {
  db.rows = [{ tx_hash: '0x1', action: 'withdraw', pool_address: '0xp', chain_id: 46630, created_at: '2026-12-16T10:00:00Z' }]
  const body = await (await get(`?address=${ME}`)).json()
  expect(db.wallet).toBe(ME.toLowerCase())
  expect(body.events).toEqual([{ hash: '0x1', kind: 'out', pool: '0xp', chainId: 46630, at: '2026-12-16T10:00:00Z' }])
})
it('says it is unavailable instead of showing an empty history', async () => {
  db.error = { message: 'down' }
  const r = await get(`?address=${ME}`)
  expect(r.status).toBe(503)
  expect((await r.json()).success).toBe(false)
})
