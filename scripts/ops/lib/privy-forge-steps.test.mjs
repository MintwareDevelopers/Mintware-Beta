import { describe, expect, it } from 'vitest'
import { getContractAddress } from 'viem'
import { rehearsalRpc, validateCreateReceipt, validateSteps } from './privy-forge-steps.mjs'

const owner = '0x1111111111111111111111111111111111111111'
const other = '0x2222222222222222222222222222222222222222'
const options = { owner, chainId: 84532, nonce: 7 }
const create = () => ({ name: 'engine.CREATE', from: owner, chainId: '0x14a34', nonce: '0x7', value: '0x0', gas: '0x100000', input: '0x6000', predicted: getContractAddress({ from: owner, nonce: 7n }) })
const call = () => ({ name: 'engine.activate', from: owner, chainId: 84532, nonce: 8, value: 0, gas: 50000, to: other, input: '0x12345678' })
describe('complete unsigned Forge plan validation', () => {
  it('accepts consecutive CREATE and CALL on the selected testnet', () => expect(validateSteps([create(), call()], options)).toHaveLength(2))
  it.each([
    ['sender', { from: other }, /sender/], ['value', { value: '0x1' }, /value/],
    ['chain', { chainId: 1 }, /chain/], ['absent chain', { chainId: undefined }, /chain/],
    ['nonce gap', { nonce: 9 }, /nonce/], ['missing nonce', { nonce: undefined }, /nonce/],
    ['CREATE prediction', { predicted: other }, /CREATE address/], ['missing CREATE prediction', { predicted: null }, /CREATE address/],
    ['missing gas', { gas: undefined }, /gas/], ['bad calldata', { input: '0x1' }, /calldata/],
    ['CREATE with target', { to: other }, /CREATE/],
  ])('rejects %s', (_, patch, error) => expect(() => validateSteps([{ ...create(), ...patch }], options)).toThrow(error))
  it('validates every step, including later nonce gaps', () => expect(() => validateSteps([create(), { ...call(), nonce: 10 }], options)).toThrow(/step 2.*nonce/))
  it('rejects empty plans', () => expect(() => validateSteps([], options)).toThrow(/no steps/))
  it('supports only explicit exact per-step value allowances', () => {
    expect(validateSteps([{ ...call(), nonce: 7, value: 5 }], { ...options, allowedValues: { 0: 5n } })).toHaveLength(1)
    expect(() => validateSteps([{ ...call(), nonce: 7, value: 6 }], { ...options, allowedValues: { 0: 5n } })).toThrow(/value/)
  })
  it('rejects nonzero value across a range of magnitudes', () => {
    for (let bits = 0n; bits < 256n; bits++) expect(() => validateSteps([{ ...create(), value: 1n << bits }], options)).toThrow(/value/)
  })
  it('checks CREATE address again in the receipt', () => {
    expect(() => validateCreateReceipt(create(), { contractAddress: other })).toThrow(/CREATE address/)
    expect(() => validateCreateReceipt(create(), { contractAddress: null })).toThrow(/CREATE address/)
    expect(() => validateCreateReceipt(create(), { contractAddress: create().predicted })).not.toThrow()
    expect(() => validateCreateReceipt(call(), { contractAddress: null })).not.toThrow()
  })
})
describe('RPC confinement', () => {
  it('supports both designated public testnets', () => {
    expect(rehearsalRpc(84532)).toBe('https://base-sepolia-rpc.publicnode.com')
    expect(rehearsalRpc(46630)).toBe('https://rpc.testnet.chain.robinhood.com')
    expect(rehearsalRpc(84532, 'http://127.0.0.1:8545')).toBe('http://127.0.0.1:8545')
    expect(rehearsalRpc(84532, 'http://127.0.0.1:80')).toBe('http://127.0.0.1:80')
  })
  it.each(['', 'https://127.0.0.1:8545', 'http://localhost:8545', 'http://127.0.0.1:8545/path', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'https://mainnet.example', 'http://127.0.0.1:8545@evil.example'])('rejects %s', rpc => expect(() => rehearsalRpc(84532, rpc)).toThrow())
  it('refuses other chains including default Anvil chain ID', () => {
    for (const chain of [1, 8453, 4663, 31337, NaN]) expect(() => rehearsalRpc(chain)).toThrow(/CHAIN/)
    expect(() => rehearsalRpc(4663, undefined, { allowMainnetReadOnly: false })).toThrow(/CHAIN/)
    expect(rehearsalRpc(4663, undefined, { allowMainnetReadOnly: true })).toBe('https://rpc.mainnet.chain.robinhood.com')
    expect(() => rehearsalRpc(4663, 'http://127.0.0.1:8545', { allowMainnetReadOnly: true })).toThrow(/mainnet/)
    expect(() => rehearsalRpc(1, undefined, { allowMainnetReadOnly: true })).toThrow(/CHAIN/)
    expect(() => validateSteps([], { owner: '0x' + '1'.repeat(40), chainId: 4663, nonce: 0 })).toThrow(/unsupported chain/)
    expect(() => validateSteps([], { owner: '0x' + '1'.repeat(40), chainId: 4663, nonce: 0, allowMainnetReadOnly: true })).toThrow(/no steps/)
    expect(() => validateSteps([], { owner: '0x' + '1'.repeat(40), chainId: 4663, nonce: 0, allowMainnetReadOnly: true, allowedValues: { 0: 1n } })).toThrow(/no value/)
  })
})
