import { beforeEach, describe, expect, it, vi } from 'vitest'

const PAY_TO = '0x1111111111111111111111111111111111111111'
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' // canonical base-sepolia USDC
const settle = vi.fn(async () => ({ success: true, txHash: '0xabc', network: 'base-sepolia' }))
vi.mock('@/lib/x402/config', () => ({
  getFacilitator: () => ({ settle }),
  defaultPayTo: () => PAY_TO,
  supportedNetworks: () => ['base-sepolia'],
}))
import { POST } from './route'

const paymentPayload = { x402Version: 2, scheme: 'exact', network: 'base-sepolia', payload: { signature: '0x', authorization: { from: PAY_TO, to: PAY_TO, value: '1' } } }
const post = (paymentRequirements: Record<string, unknown>) =>
  POST(new Request('http://localhost/api/x402/settle', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paymentRequirements, paymentPayload }),
  }) as never)

describe('POST /api/x402/settle', () => {
  beforeEach(() => settle.mockClear())

  it('passes x402 payment to the configured DIRECT facilitator without Gateway permits', async () => {
    // Asset was an arbitrary 0x2222… contract here before — accepting that was self-audit OFFCHAIN-MONEY-03.
    const paymentRequirements = { payTo: PAY_TO, network: 'base-sepolia', asset: USDC }
    const response = await post(paymentRequirements)
    expect(response.status).toBe(200)
    expect(settle).toHaveBeenCalledWith(paymentRequirements, paymentPayload)
  })

  it('rejects caller-chosen network, asset or payee before any chain call (OFFCHAIN-MONEY-03)', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ payTo: PAY_TO, network: 'base', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }, 'unsupported_network'],
      [{ payTo: PAY_TO, network: 'base-sepolia', asset: '0x000000000000000000000000000000000000dEaD' }, 'unsupported_asset'],
      [{ payTo: '0x00000000000000000000000000000000000000bb', network: 'base-sepolia', asset: USDC }, 'payee_not_allowed'],
    ]
    for (const [reqs, reason] of cases) {
      const res = await post(reqs)
      expect(res.status).toBe(400)
      expect((await res.json()).errorReason).toBe(reason)
    }
    expect(settle).not.toHaveBeenCalled()
  })

  it('never returns a thrown RPC error message (API-AUTH-03)', async () => {
    settle.mockRejectedValueOnce(new Error('HTTP request failed. URL: https://rpc.example.invalid/v2/PROVIDER_KEY_PLACEHOLDER'))
    const res = await post({ payTo: PAY_TO, network: 'base-sepolia', asset: USDC })
    expect(res.status).toBe(502)
    const text = await res.text()
    expect(JSON.parse(text).errorReason).toBe('transfer_failed')
    expect(text).not.toMatch(/https?:\/\/|PROVIDER_KEY/)
  })
})
