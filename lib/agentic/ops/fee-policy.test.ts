import { existsSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { keccak256, type Hex, type PublicClient } from 'viem'
import { readFeePolicy } from './fee-policy'
import { normalize } from '../supervisor/adapters'
import { registry } from '../supervisor/registry'
import { capitalFacts } from '../capital/facts'
import { fixture } from '@/evals/agentic/capital/scenarios'
const engine = `0x${'1'.repeat(40)}` as const
const policy = `0x${'2'.repeat(40)}` as const
const recipient = `0x${'3'.repeat(40)}` as const

describe('fee policy snapshot', () => {
  it('pins reads, reports owed and pending ETA, and applies the ceiling', async () => {
    const reads: {blockNumber: bigint}[] = []
    let bps = 1000n
    const client = { readContract: async (args: {functionName: string; args?: unknown[]; blockNumber: bigint}) => {
      reads.push(args)
      switch (args.functionName) {
        case 'policy': return policy
        case 'feesOwed0': return 7n
        case 'feesOwed1': return 11n
        case 'FEE_CEILING_BPS': return 2000
        case 'feeTerms': return [bps, recipient]
        case 'settings': return args.args?.[1] === 0 ? [bps, 1500n, 2000000000n] : [BigInt(recipient), 0n, 0n]
      }
    }} as unknown as PublicClient
    const result = await readFeePolicy(client, engine, 42n)
    expect(result.effectiveBps).toBe(1000)
    expect(result.owed).toEqual(['7', '11'])
    expect(result.pending).toEqual([{param: 0, value: '1500', eta: '2000000000'}])
    expect(reads.every(r => r.blockNumber === 42n)).toBe(true)
    const inbox = normalize(registry[0], 'ops', {snapshot: {feePolicy: result}})
    expect(inbox.conditions.map(c => c.audience)).toEqual(['operations', 'owner_signer'])
    expect(inbox.conditions.every(c => c.type === 'notice' && c.title.includes('2000000000'))).toBe(true)
    const snapshot = fixture()
    snapshot.positions[0].feePolicy = result
    snapshot.positions[0].fees.netOfProtocolFee = true
    expect(capitalFacts(snapshot).some(f => f.text.includes('Mintware takes 10% of trading fees earned'))).toBe(true)
    bps = 2001n
    expect((await readFeePolicy(client, engine, 42n)).effectiveBps).toBe(0)
  })
  it('does not fabricate fee terms when policy reads fail', async () => {
    const client = {readContract: async () => {throw Error('unavailable')}} as unknown as PublicClient
    await expect(readFeePolicy(client, engine, 42n)).rejects.toThrow('unavailable')
  })
})

it('capital sums actual net receipts across historical fee-rate changes', async () => {
  const { collectedFees } = await import('../capital/read')
  const client = {
    getCode: async () => '0x12',
    getContractEvents: async ({eventName}: {eventName: string}) => {
      expect(eventName).toBe('TradingFeesCollected')
      return [{args:{gross0:100n,gross1:200n,fee0:10n,fee1:20n}},
        {args:{gross0:100n,gross1:200n,fee0:20n,fee1:40n}}]
    },
  } as unknown as PublicClient
  const fees = await collectedFees(client, engine, 42n, [{token:engine,decimals:18},{token:policy,decimals:6}], true)
  expect(fees.netOfProtocolFee).toBe(true)
  expect(fees.amounts?.map(a => a.amount)).toEqual(['170','340'])
})

it('capital includes net adapter yield and discloses it only for known modules', async () => {
  const { collectedFees } = await import('../capital/read')
  const client = {
    getCode: async () => '0x12',
    getContractEvents: async ({eventName}: {eventName: string}) => eventName === 'AdapterYieldCollected'
      ? [{args:{token:engine,gross:100n,fee:10n}}, {args:{token:policy,gross:200n,fee:40n}}]
      : [{args:{gross0:10n,gross1:20n,fee0:1n,fee1:2n}}],
  } as unknown as PublicClient
  const fees = await collectedFees(client,engine,42n,[{token:engine,decimals:18},{token:policy,decimals:6}],true,true)
  expect(fees.amounts?.map(a => a.amount)).toEqual(['99','178'])
  const snapshot = fixture()
  snapshot.positions[0].feePolicy = {address:policy,feeBps:'1000',effectiveBps:1000,recipient,owed:['0','0'],pending:[]}
  expect(capitalFacts(snapshot).some(f => f.id.includes('adapter-fee-terms'))).toBe(false)
  snapshot.positions[0].feePolicy.adapterYieldFee = true
  expect(capitalFacts(snapshot).some(f => f.text.includes('Mintware takes 10% of what idle funds earn'))).toBe(true)
})

it('recognizes the current compiled lifecycle module and rejects unknown runtime at the snapshot block', async context => {
  const path = 'contracts-v4/out/MintwareMarketLifecycleModule.sol/MintwareMarketLifecycleModule.json'
  if (!existsSync(path)) {
    const reason = `SKIP: compiled artifact absent: ${path}; lifecycle bytecode guard not run`
    console.warn(reason)
    context.skip(reason)
    return
  }
  const { readFile } = await import('node:fs/promises')
  const artifact = JSON.parse(await readFile(path,'utf8'))
  let code = artifact.deployedBytecode.object as Hex
  // This is a local runtime fixture, not code fetched from a deployed snapshot. Require the
  // artifact, constructor pin and installer payload to agree before testing recognition.
  const engineSource = await readFile('contracts-v4/src/vaults/MintwareMarketEngine.sol', 'utf8')
  const pin = engineSource.match(/EXPECTED_LIFECYCLE_MODULE_CODEHASH\s*=\s*(0x[0-9a-f]{64})/)?.[1]
  expect(pin, 'current constructor pin').toBeDefined()
  expect(keccak256(code), 'rebuild stale lifecycle artifacts').toBe(pin)
  expect((await readFile('contracts-v4/script/data/MintwareMarketLifecycleModuleV2.creation.hex', 'utf8')).trim())
    .toBe(artifact.bytecode.object)
  const client = {
    readContract: async ({functionName, blockNumber}: {functionName: string; blockNumber: bigint}) => {
      expect(blockNumber).toBe(42n)
      switch(functionName) {
        case 'policy': return policy
        case 'lifecycleModule': return engine
        case 'feesOwed0': return 7n
        case 'feesOwed1': return 11n
        case 'FEE_CEILING_BPS': return 2000
        case 'feeTerms': return [1000n,recipient]
        case 'settings': return [0n,0n,0n]
        default: throw Error('unexpected read')
      }
    },
    getCode: async ({address,blockNumber}: {address:string;blockNumber:bigint}) => {
      expect(address).toBe(engine); expect(blockNumber).toBe(42n); return code
    },
  } as unknown as PublicClient
  expect((await readFeePolicy(client,engine,42n)).adapterYieldFee).toBe(true)
  code = '0x12'
  expect((await readFeePolicy(client,engine,42n)).adapterYieldFee).toBeUndefined()
})
