// OFFCHAIN-MONEY-08 (self-audit 2026-12) regressions: the MEV normalizer must treat LI.FI
// quotes as untrusted — pinned Diamond target + spender, matching tokens/amount/recipient,
// bounded minimum-out, capped gas price, and every receipt checked before success.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chain = vi.hoisted(() => ({
  read: vi.fn(),
  receipt: vi.fn(),
  gasPrice: vi.fn(),
  write: vi.fn(),
  send: vi.fn(),
}))

vi.mock('viem', async (original) => ({
  ...await original<typeof import('viem')>(),
  createPublicClient: () => ({
    readContract: chain.read,
    waitForTransactionReceipt: chain.receipt,
    getGasPrice: chain.gasPrice,
  }),
  createWalletClient: () => ({ writeContract: chain.write, sendTransaction: chain.send }),
}))
vi.mock('viem/accounts', () => ({
  privateKeyToAccount: () => ({ address: TREASURY }),
}))

import { LIFI_DIAMOND_BY_CHAIN, runNormalizeMev, validateLifiQuote, type LifiQuote } from './sweep'

const TREASURY = '0x00000000000000000000000000000000000000aa'
const FEE_VAULT = '0x00000000000000000000000000000000000000fe'
const ATTACKER = '0x00000000000000000000000000000000000000ee'
const DIAMOND = LIFI_DIAMOND_BY_CHAIN[8453]
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const WETH = '0x4200000000000000000000000000000000000006'
const AMOUNT = 10n ** 18n

function goodQuote(over: Partial<{ to: string; spender: string; toToken: string; toAddress: string; toAmount: string; toAmountMin: string; value: string; fromAmount: string }> = {}): LifiQuote {
  return {
    action: {
      fromChainId: 8453, toChainId: 8453,
      fromToken: { address: WETH }, toToken: { address: over.toToken ?? USDC },
      fromAmount: over.fromAmount ?? AMOUNT.toString(), fromAddress: TREASURY, toAddress: over.toAddress ?? TREASURY,
    },
    estimate: {
      approvalAddress: over.spender ?? DIAMOND,
      toAmount: over.toAmount ?? '3500000000',
      toAmountMin: over.toAmountMin ?? '3482500000',
    },
    transactionRequest: {
      to: over.to ?? DIAMOND, from: TREASURY, data: '0xdeadbeef00', value: over.value ?? '0',
      chainId: 8453, gasPrice: '999999999999999', gasLimit: '99999999',
    },
  }
}

// Dust-check sentinel quotes (toToken = native ETH) price 1 token at 1 ETH; the real swap
// quote returns `swapQuote`.
function stubQuote(swapQuote: LifiQuote) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.includes('toToken=0x0000000000000000000000000000000000000000')
      ? { estimate: { toAmountMin: '1000000000000000000' } }
      : swapQuote,
  })))
}

const expected = { chainId: 8453, fromToken: WETH, toToken: USDC, amount: AMOUNT, treasury: TREASURY }
const limits = { maxSlippageBps: 100n }

describe('validateLifiQuote', () => {
  it('accepts a quote that matches the request and pins the Diamond', () => {
    const v = validateLifiQuote(goodQuote(), expected, limits)
    expect(v.to.toLowerCase()).toBe(DIAMOND)
    expect(v.spender?.toLowerCase()).toBe(DIAMOND)
    expect(v.toAmountMin).toBe(3482500000n)
  })

  it.each([
    ['a non-Diamond tx target', { to: ATTACKER }],
    ['a non-Diamond approval spender', { spender: ATTACKER }],
    ['a different output token', { toToken: WETH }],
    ['a recipient other than the treasury', { toAddress: ATTACKER }],
    ['a different input amount', { fromAmount: '1' }],
    ['a minimum-out beyond the slippage bound', { toAmountMin: '1' }],
    ['a minimum-out above toAmount', { toAmountMin: '4000000000' }],
    ['native value attached to an ERC-20 swap', { value: '1' }],
  ])('rejects %s', (_label, over) => {
    expect(() => validateLifiQuote(goodQuote(over), expected, limits)).toThrow()
  })

  it('refuses a chain with no pinned Diamond', () => {
    expect(() => validateLifiQuote(goodQuote(), { ...expected, chainId: 1 }, limits)).toThrow(/no pinned/)
  })
})

describe('runNormalizeMev', () => {
  let balances: Record<string, bigint>
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('MEV_TREASURY_PRIVATE_KEY', 'sentinel-not-a-key')
    vi.stubEnv('FEE_VAULT_ADDRESS', FEE_VAULT)
    vi.stubEnv('TREASURY_SWAP_MAX_GAS_PRICE_WEI', '')
    balances = { [WETH.toLowerCase()]: AMOUNT }
    let usdcReads = 0
    chain.read.mockImplementation(async ({ address, functionName }: any) => {
      if (functionName === 'allowance') return 0n
      if (functionName === 'balanceOf') {
        if (address.toLowerCase() === USDC.toLowerCase()) {
          // balanceOf(USDC): token-loop read (0), before-swap (0), after-swap (proceeds)
          usdcReads++
          return usdcReads >= 3 ? 3500000000n : 0n
        }
        return balances[address.toLowerCase()] ?? 0n
      }
      throw new Error(`unexpected read ${functionName}`)
    })
    chain.gasPrice.mockResolvedValue(10_000_000n) // 0.01 gwei
    chain.write.mockResolvedValue('0xapprove')
    chain.send.mockResolvedValue('0xswap')
    chain.receipt.mockResolvedValue({ status: 'success' })
    stubQuote(goodQuote())
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

  const wethResult = (r: Awaited<ReturnType<typeof runNormalizeMev>>) => r.results.find((x) => x.symbol === 'WETH')!

  it('swaps through the pinned Diamond with our own capped gas price, ignoring quote gas fields', async () => {
    const report = await runNormalizeMev()
    expect(wethResult(report).status).toBe('swapped')
    const sent = chain.send.mock.calls[0][0]
    expect(sent.to.toLowerCase()).toBe(DIAMOND)
    expect(sent.gasPrice).toBe(10_000_000n)
    expect(sent.gasLimit).toBeUndefined()
    const approve = chain.write.mock.calls.find((c) => c[0].functionName === 'approve' && c[0].address === WETH)!
    expect(approve[0].args[0].toLowerCase()).toBe(DIAMOND)
  })

  it('never sends when the quote targets a non-Diamond contract', async () => {
    stubQuote(goodQuote({ to: ATTACKER }))
    const report = await runNormalizeMev()
    expect(wethResult(report).status).toBe('error')
    expect(chain.send).not.toHaveBeenCalled()
    expect(chain.write).not.toHaveBeenCalled()
  })

  it('never approves a non-Diamond spender', async () => {
    stubQuote(goodQuote({ spender: ATTACKER }))
    const report = await runNormalizeMev()
    expect(wethResult(report).status).toBe('error')
    expect(chain.write).not.toHaveBeenCalled()
  })

  it('refuses to transact above the gas-price ceiling', async () => {
    chain.gasPrice.mockResolvedValue(5_000_000_000n) // 5 gwei > default 1 gwei
    const report = await runNormalizeMev()
    expect(wethResult(report).status).toBe('error')
    expect(chain.send).not.toHaveBeenCalled()
    expect(chain.write).not.toHaveBeenCalled()
  })

  it('does not record success when the swap receipt reverted', async () => {
    chain.receipt.mockImplementation(async ({ hash }: any) => ({ status: hash === '0xswap' ? 'reverted' : 'success' }))
    const report = await runNormalizeMev()
    expect(wethResult(report).status).toBe('error')
    expect(report.tokensNormalized).toBe(0)
    expect(chain.write.mock.calls.some((c) => c[0].functionName === 'receiveFees')).toBe(false)
  })

  it('does not swap when the approval receipt reverted', async () => {
    chain.receipt.mockResolvedValue({ status: 'reverted' })
    const report = await runNormalizeMev()
    expect(wethResult(report).status).toBe('error')
    expect(chain.send).not.toHaveBeenCalled()
  })

  it('does not book proceeds below the quoted minimum-out', async () => {
    stubQuote(goodQuote({ toAmount: '4000000000', toAmountMin: '3990000000' }))
    const report = await runNormalizeMev()
    expect(wethResult(report).status).toBe('error')
    expect(chain.write.mock.calls.some((c) => c[0].functionName === 'receiveFees')).toBe(false)
  })
})
