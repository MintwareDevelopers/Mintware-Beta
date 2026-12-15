import { beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HolderWrap } from './HolderWrap'
import type { HolderState } from '@/lib/agentic/holder/state'
const mock = vi.hoisted(() => ({ address: '0x0000000000000000000000000000000000000001' as string | undefined, chainId:84532, data:undefined as HolderState | undefined, isError:false }))
vi.mock('wagmi', () => ({useAccount:()=>mock,usePublicClient:()=>({}),useSwitchChain:()=>({switchChainAsync:vi.fn()}),useWriteContract:()=>({writeContractAsync:vi.fn()})}))
vi.mock('@/components/web2/providers', () => ({useMintwarePrivy:()=>({enabled:true,ready:true,login:vi.fn(),connectWallet:vi.fn()})}))
vi.mock('@tanstack/react-query', () => ({useQuery:()=>({...mock,refetch:vi.fn()})}))
const render = () => renderToStaticMarkup(createElement(HolderWrap,{listing:{id:'base-test-rwa-wrapper',chainId:84532,address:'0x0000000000000000000000000000000000000002',underlying:'0x0000000000000000000000000000000000000003',deployBlock:1,noticeSeconds:172800}}))
beforeEach(() => {
  mock.address = '0x0000000000000000000000000000000000000001';mock.chainId=84532;mock.isError=false
  mock.data = {decimals:6,underlyingBalance:100n,balance:50n,allowance:0n,backingRatio:10000n,mode:1,approved:true,frozen:false,underlyingFrozen:false,custodyFrozen:false,paused:false,requestsPaused:false,pending:5n,claimable:5n,claimableAssets:5n,since:100,claimed:false,now:200,block:5n}
})
it('renders partial fulfilment, policy notice and an enabled claim', () => {
  const html=render()
  expect(html).toContain('1. Approve underlying');expect(html).toContain('2. Mint wX')
  expect(html).toContain('not a contract-enforced delay');expect(html).toContain('1970-01-03T00:01:40.000Z')
  expect(html).toContain('part of');expect(html).not.toContain('Instant unwrap')
  expect(html).toMatch(/<button class="[^"]*">Claim fulfilled amount<\/button>/)
})
it('disables claims for wrong chain, freeze, and failed reads but not request pause', () => {
  mock.data!.requestsPaused=true
  expect(render()).toMatch(/<button class="[^"]*">Claim fulfilled amount<\/button>/)
  mock.chainId=1
  expect(render()).toMatch(/<button[^>]*disabled="">Claim fulfilled amount<\/button>/)
  mock.chainId=84532;mock.data!.frozen=true
  expect(render()).toMatch(/<button[^>]*disabled="">Claim fulfilled amount<\/button>/)
  mock.data!.frozen=false;mock.isError=true
  expect(render()).toContain('Chain state unavailable')
  expect(render()).toMatch(/<button[^>]*disabled="">Claim fulfilled amount<\/button>/)
})
it('shows instant unwrap only for sync mode and connect only without a holder', () => {
  mock.data!.mode=0
  expect(render()).toContain('Instant unwrap');expect(render()).not.toContain('Request redemption')
  mock.address=undefined
  expect(render()).toContain('Connect holder wallet');expect(render()).not.toContain('Mint wX')
})
