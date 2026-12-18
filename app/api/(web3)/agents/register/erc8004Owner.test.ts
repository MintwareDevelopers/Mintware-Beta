import { afterEach, describe, expect, it } from 'vitest'
import { readErc8004Owner } from './erc8004Owner'

describe('readErc8004Owner', () => {
  afterEach(() => { delete process.env.ERC8004_RPC_URL })
  it('reports unverifiable (never a guessed owner) when the RPC cannot be reached', async () => {
    process.env.ERC8004_RPC_URL = 'http://127.0.0.1:9' // closed local port — no external network
    expect(await readErc8004Owner(1n)).toEqual({ ok: false, reason: 'unverifiable' })
  })
})
