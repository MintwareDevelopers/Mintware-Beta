import { z } from 'zod'
import { keccak256, parseAbi, type Address, type PublicClient } from 'viem'
import deployments from '@/config/deployments.json'
import policy from '@/config/agentic/test-wrapper.json'
import { readWrapperState, wrapperChanges } from './monitor/wrapper'
import { readRedemption, RedemptionWatchSchema } from './redemption/read'
import { readCapital } from './capital/read'
import { sha256 } from './sources'

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(v => !/^0x0{40}$/i.test(v)).transform(v => v as Address)
const hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/).refine(v => !/^0x0{64}$/i.test(v))
export const TestWrapperDeployment = z.object({
  address, underlying: address, holder: address,
  issuer: z.literal('0x9c646C48a302f4725450669f1218d3FDb3e933AD'),
  chainId: z.literal(84532), status: z.literal('testnet'),
  deployBlock: z.number().int().positive().safe(), monitorFromBlock: z.number().int().positive().safe(),
  runtimeCodeHash: hash, underlyingCodeHash: hash, deployTx: hash,
}).refine(d => d.address.toLowerCase() !== d.underlying.toLowerCase() && d.monitorFromBlock >= d.deployBlock,
  'distinct token and wrapper; monitoring starts no earlier than wrapper deployment')
export type TestWrapperRecord = z.infer<typeof TestWrapperDeployment>
/** Separate wrapper registry: never misrepresent a standalone wrapper as an engine/pool admission. */
export function testWrapperRegistry(raw: unknown = deployments.testnet['base-sepolia'].MintwareTestRwaWrapper) {
  if ((raw as {status?: string})?.status === 'pending-broadcast') return []
  const d = TestWrapperDeployment.parse(raw)
  const watch = {chainId:84532, wrapper:d.address, underlying:d.underlying, fromBlock:String(d.monitorFromBlock), accounts:[d.holder]}
  const value = '48 hours notice'
  const text = `TESTNET ONLY, no value. Issuer policy; not enforced by contract.\nredemption: ${value}`
  const redemption = RedemptionWatchSchema.parse({
    // Standalone watch identity, NOT evidence of pool membership or market admission.
    market:d.address, wrapper:d.address, underlying:d.underlying, deploymentBlock:String(d.deployBlock),
    redemption:{status:'stated',value,citations:[{sourceId:'t57-test-issuer-policy',page:1,quote:value}]},
    sources:[{sourceId:'t57-test-issuer-policy',url:'file:///.claude/rules/agentic.md#test-rwa-wrapper-t57',
      fetchedAt:'2026-12-14T00:00:00.000Z',contentHash:sha256(text),sections:[{page:1,text}]}],
  })
  return [{id:policy.id, cadenceSecs:policy.cadenceSecs, agents:policy.agents, deployment:d, monitor:watch, redemption, capital:watch}]
}
const identityAbi = parseAbi(['function issuer() view returns (address)', 'function feeSink() view returns (address)'])
/** Read-only daily run. Runtime and issuer binding are checked before agent reads. No LLM/paid API. */
export async function runTestWrapperDaily(client: PublicClient, raw?: unknown) {
  const entries = testWrapperRegistry(raw)
  if (!entries.length) return {status:'pending-broadcast' as const, reports:[]}
  if (await client.getChainId() !== 84532) throw Error('test_wrapper_chain_mismatch')
  const head = await client.getBlock()
  if (!head.number || !head.hash) throw Error('test_wrapper_head_unavailable')
  const reports = []
  for (const entry of entries) {
    const d = entry.deployment
    for (const [address, expected] of [[d.address,d.runtimeCodeHash],[d.underlying,d.underlyingCodeHash]] as const) {
      const code = await client.getCode({address,blockNumber:head.number})
      if (!code || code === '0x' || keccak256(code).toLowerCase() !== expected.toLowerCase()) throw Error('test_wrapper_code_mismatch')
    }
    for (const [address,functionName] of [[d.address,'issuer'],[d.address,'feeSink'],[d.underlying,'issuer']] as const) {
      const owner = await client.readContract({address,abi:identityAbi,functionName,blockNumber:head.number})
      if (owner.toLowerCase() !== d.issuer.toLowerCase()) throw Error('test_wrapper_issuer_mismatch')
    }
    const monitor = await readWrapperState(client,entry.monitor,head.number)
    const redemption = await readRedemption(client,entry.redemption,BigInt(d.deployBlock),head.number)
    const pinned = {...client,getBlock:(async (args?: {blockNumber?:bigint}) => args?.blockNumber !== undefined ? client.getBlock(args) : head)} as PublicClient
    const capital = await readCapital(d.holder,{entries:[],inbox:[],clients:{84532:pinned},wrappers:[entry.capital]})
    if (capital.unavailable.length) throw Error('test_wrapper_capital_unavailable')
    reports.push({id:entry.id, label:policy.label, block:String(head.number), monitor, alerts:wrapperChanges(monitor), redemption, capital})
  }
  if ((await client.getBlock({blockNumber:head.number})).hash !== head.hash) throw Error('test_wrapper_reorg')
  return {status:'observed' as const,reports}
}
