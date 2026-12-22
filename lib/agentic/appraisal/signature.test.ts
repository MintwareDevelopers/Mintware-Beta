import { describe, expect, it, vi } from 'vitest'
import { decodeFunctionData, hashTypedData, type LocalAccount } from 'viem'
import { appraisalTypedData, signAppraisal, signedAppraisalData, SIGNED_APPRAISAL_ABI } from './signature'
import { getPrivyAppraisalSigner } from '@/lib/web3/oracleSigner'

const input = { hook: '0x1111111111111111111111111111111111111111', chainId: 84532,
  appraiser: '0x2222222222222222222222222222222222222222', tick: 230280, priceWad: '99900000000000000000',
  timestamp: '1000', validUntil: '2000', nonce: '3', reportHash: `0x${'ab'.repeat(32)}`, sourceEpoch: '1' }
const expected = { hook: input.hook as `0x${string}`, chainId: input.chainId, tick: input.tick,
  observation: 1000, now: 1500, reportHash: input.reportHash, priceWad: BigInt(input.priceWad) }

describe('signed appraisal transport', () => {
  it('uses the provided signer with the complete typed payload and encodes the new ABI', async () => {
    const signTypedData = vi.fn(async () => '0x1234' as const)
    const result = await signAppraisal(input, async () => ({ address: input.appraiser, signTypedData } as unknown as LocalAccount))
    expect(signTypedData).toHaveBeenCalledWith(appraisalTypedData(input))
    const decoded = decodeFunctionData({ abi: SIGNED_APPRAISAL_ABI, data: signedAppraisalData(result, expected) })
    expect(decoded).toMatchObject({ functionName: 'postAppraisal', args: [230280, 1000n, input.reportHash, 2000n, 3n, '0x1234'] })
  })
  it('refuses a different signing wallet before signing', async () => {
    const signTypedData = vi.fn()
    await expect(signAppraisal(input, async () => ({ address: input.hook, signTypedData } as unknown as LocalAccount))).rejects.toThrow('appraiser_signer_mismatch')
    expect(signTypedData).not.toHaveBeenCalled()
  })
  it.each(['hook', 'chainId', 'tick', 'priceWad', 'timestamp', 'validUntil', 'nonce', 'reportHash', 'sourceEpoch'] as const)(
    'binds %s in the typed digest', field => {
      const changed = { ...input, [field]: typeof input[field] === 'number' ? Number(input[field]) + 1
        : field === 'hook' ? input.appraiser : field === 'reportHash' ? `0x${'cd'.repeat(32)}` : String(BigInt(input[field]) + 1n) }
      expect(hashTypedData(appraisalTypedData(changed))).not.toBe(hashTypedData(appraisalTypedData(input)))
    })
  it('refuses unsigned, expired and mismatched envelopes', () => {
    expect(() => signedAppraisalData(undefined, expected)).toThrow()
    for (const patch of [{ hook: input.appraiser }, { chainId: 1 }, { tick: 230281 }, { timestamp: '999' },
      { priceWad: '1' }, { validUntil: '1499' }, { reportHash: `0x${'cd'.repeat(32)}` }])
      expect(() => signedAppraisalData({ ...input, signature: '0x1234', ...patch }, expected)).toThrow('scope_mismatch')
  })
  it('Privy appraiser path cannot fall back to env-key mode', async () => {
    vi.stubEnv('ORACLE_SIGNER_PROVIDER', 'env-key')
    vi.stubEnv('PRIVY_APP_ID', '')
    vi.stubEnv('PRIVY_APP_SECRET', '')
    try { await expect(getPrivyAppraisalSigner()).rejects.toThrow('requires PRIVY_APP_ID') }
    finally { vi.unstubAllEnvs() }
  })
})
