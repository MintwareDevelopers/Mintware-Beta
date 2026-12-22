import { expect, it, vi } from 'vitest'
vi.mock('@/lib/web3/oracleSigner', () => ({ getPrivyAppraisalSigner: vi.fn() }))
import { appraisalTypedData } from '../../../lib/agentic/appraisal/signature'
import { initialAppraisal } from './current-engine-appraisal.mjs'
it.each([-230280, 230280])('matches the canonical appraisal envelope in either pool ordering (%i)', tick => {
  const hook = '0x1111111111111111111111111111111111111111'
  const reportHash = `0x${'ab'.repeat(32)}`
  expect(initialAppraisal({ hook, chainId: 84532, tick, priceWad: 100n, observation: 1000n, reportHash }))
    .toEqual(appraisalTypedData({ hook, chainId: 84532, tick, priceWad: '100', timestamp: '1000',
      validUntil: '2593000', nonce: '0', reportHash, sourceEpoch: '1' }))
})
it('rejects unsupported chain, price or tick before signing', () => {
  const input = { hook: '0x1111111111111111111111111111111111111111', chainId: 84532, tick: 230280, priceWad: 1n, observation: 1n, reportHash: `0x${'ab'.repeat(32)}` }
  for (const patch of [{ chainId: 1 }, { priceWad: 0n }, { tick: 230281 }, { observation: -1n }]) expect(() => initialAppraisal({ ...input, ...patch })).toThrow()
})
