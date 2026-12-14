import { it, expect } from 'vitest'
import { capitalFacts } from './facts'
import { blankPosition } from './read'
import type { WrapperState } from '../monitor/wrapper'

it('discloses 1:1 claim, underlying-controlled redemption, controls and no earnings promise', () => {
  const wrapper = {underlying:'0x'+'2'.repeat(40),backing:'99',supply:'100',paused:true,underlyingFrozen:false,freezeEnabled:false} as WrapperState
  const position = {...blankPosition('wx',84532,'0x'+'1'.repeat(40),'10'),kind:'wrapper' as const,wrapper,shares:'100'}
  const facts = capitalFacts({label:'Testnet only',wallet:'0x'+'3'.repeat(40),blocks:{},positions:[position],unavailable:[],excluded:[]})
  expect(facts.find(f => f.id === 'wx:what')?.text).toBe(`wX is a wrapped claim on ${wrapper.underlying}, 1:1 while fully backed; anyone can redeem if the underlying accepts the receiver.`)
  expect(facts.find(f => f.id === 'wx:exit')?.text).toContain('floor(backing × shares / supply)')
  expect(facts.find(f => f.id === 'wx:wrapper-controls')?.text).toContain('Backing: 99 base units; supply: 100')
  expect(facts.find(f => f.id === 'wx:wrapper-controls')?.text).toContain('freeze power: disabled')
  expect(facts.find(f => f.id === 'wx:source')?.text).toContain('No live earnings source')
})

it('capital reader includes configured wrapper balances at the pinned block and reports read failures', async () => {
  const {readCapital} = await import('./read')
  const {encodeAbiParameters} = await import('viem')
  const wallet = ('0x'+'3'.repeat(40)) as `0x${string}`
  const token = ('0x'+'2'.repeat(40)) as `0x${string}`
  const wrapper = ('0x'+'1'.repeat(40)) as `0x${string}`
  const calls: Record<string,unknown>[] = []
  const client = {
    getChainId:async () => 84532,
    getBlock:async () => ({number:10n,hash:'0x'+'a'.repeat(64),timestamp:100n}),
    readContract:async (args:Record<string,unknown>) => {
      calls.push(args)
      if (args.functionName === 'balanceOf' && args.blockNumber === 4n) return 90n
      return ({underlying:token,issuer:wallet,totalSupply:100n,balanceOf:100n,pauseSelector:'0x5c975abb',freezeSelector:'0x00000000',verifiedSelector:'0x00000000',rebaseSelector:'0x00000000',freezeEnabled:false,pendingIssuer:wallet,pendingIssuerEta:0n,approved:true,frozen:false} as Record<string,unknown>)[args.functionName as string]
    },
    call:async () => ({data:encodeAbiParameters([{type:'uint256'}],[0n])}),
    getContractEvents:async (args:{address:string;args?:{to?:string}}) => args.address === token && args.args?.to === wrapper ? [{eventName:'Transfer',args:{from:wallet,to:wrapper,value:10n}}] : [],
  } as unknown as import('viem').PublicClient
  const options = {entries:[],inbox:[],clients:{84532:client},wrappers:[{chainId:84532,wrapper,underlying:token,fromBlock:'5',accounts:[wallet]}]}
  const result = await readCapital(wallet,options)
  expect(result.positions[0]).toMatchObject({kind:'wrapper',shares:'100',wrapper:{backing:'100',supply:'100',rebaseDetected:false}})
  expect(calls.every(c => c.blockNumber === 10n || (c.functionName === 'balanceOf' && c.blockNumber === 4n))).toBe(true)
  expect(calls.some(c => c.blockNumber === 4n)).toBe(true)
  client.call = async () => {throw Error('RPC unavailable')}
  const failed = await readCapital(wallet,options)
  expect(failed.positions.filter(p => p.kind === 'wrapper')).toHaveLength(0)
  expect(failed.unavailable[0].reason).toContain('Wrapper state unavailable')
})
