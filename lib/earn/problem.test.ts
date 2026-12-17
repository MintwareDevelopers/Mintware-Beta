import { describe, expect, it } from 'vitest'
import { encodeErrorResult, ContractFunctionRevertedError, UserRejectedRequestError, WaitForTransactionReceiptTimeoutError } from 'viem'
import { describeProblem, ENGINE_ERRORS, problemKind, RevertedError } from './problem'
import { pairSymbols, tokenName } from './labels'

const wrap = (cause: unknown) => Object.assign(new Error('outer'), { cause })
describe('describeProblem', () => {
  it('knows when someone said no, however deep the error is', () => {
    expect(problemKind(wrap(new UserRejectedRequestError(new Error('x'))))).toBe('declined')
    expect(problemKind({ code: 4001, message: 'MetaMask Tx Signature: User denied transaction signature.' })).toBe('declined')
  })
  it('never calls a slow receipt a failure', () => {
    const p = describeProblem(new WaitForTransactionReceiptTimeoutError({ hash: `0x${'ab'.repeat(32)}` }))
    expect(p.kind).toBe('late')
    expect(p.money).toBe('On its way')
    expect(p.title).not.toMatch(/fail/i)
    expect(p.body).toMatch(/don’t send it again/)
  })
  it('admits the network kept its fee only when something was mined', () => {
    expect(describeProblem(new RevertedError()).note).toMatch(/fee/)
    expect(describeProblem(new Error('anything')).note).toBe('Nothing was sent')
  })
  it('reads the engine’s own errors', () => {
    const revert = (errorName: 'PoolMarkDeviationExceeded' | 'EnforcedPause' | 'PrincipalCapExceeded' | 'ZeroShares') =>
      wrap(new ContractFunctionRevertedError({ abi: ENGINE_ERRORS, data: encodeErrorResult({ abi: ENGINE_ERRORS, errorName }), functionName: 'deposit' }))
    expect(problemKind(revert('PoolMarkDeviationExceeded'))).toBe('price')
    expect(problemKind(revert('EnforcedPause'))).toBe('paused')
    expect(problemKind(revert('PrincipalCapExceeded'))).toBe('full')
    expect(problemKind(revert('ZeroShares'))).toBe('small')
  })
  it('always says where the money is, what happened and what to do', () => {
    for (const e of [new Error('x'), { code: 4001 }, new RevertedError(), new Error('insufficient funds for gas'), new Error('Failed to fetch'), new Error('No connected wallet')]) {
      const p = describeProblem(e)
      expect(p.title && p.money && p.note && p.body).toBeTruthy()
      expect(p.title).not.toMatch(/error|undefined/i)
    }
  })
})
describe('labels', () => {
  it('names the tokens plainly and drops a test prefix or fee suffix', () => {
    expect(pairSymbols('WETH / USDC')).toEqual(['WETH', 'USDC'])
    expect(pairSymbols('tPONS/tUSDG 0.3%')).toEqual(['PONS', 'USDG'])
    expect(tokenName('WETH')).toBe('Ether')
    expect(pairSymbols(null)).toEqual(['TOKEN', 'USDG'])
  })
})
