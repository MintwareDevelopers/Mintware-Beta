import { beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { IssuerWrap } from './IssuerWrap'
const mock=vi.hoisted(()=>({ready:true,authenticated:false,enabled:true,address:'0x0000000000000000000000000000000000000001' as string|undefined,client:vi.fn(),send:vi.fn()}))
vi.mock('wagmi',()=>({useAccount:()=>({address:mock.address,chainId:84532}),usePublicClient:()=>({getChainId:mock.client}),useSendTransaction:()=>({sendTransactionAsync:mock.send}),useSwitchChain:()=>({switchChainAsync:vi.fn()})}))
vi.mock('@/components/web2/providers',()=>({useMintwarePrivy:()=>({...mock,login:vi.fn(),connectWallet:vi.fn()})}))
const render=()=>renderToStaticMarkup(createElement(IssuerWrap,{admissions:[]}))
beforeEach(()=>{mock.ready=true;mock.authenticated=false;mock.address='0x0000000000000000000000000000000000000001';mock.client.mockClear();mock.send.mockClear()})
it('requires a signed-in Privy session even when wagmi already has a wallet',()=>{
  expect(render()).toContain('Sign in with issuer wallet');expect(render()).not.toContain('Check asset')
  expect(mock.client).not.toHaveBeenCalled();expect(mock.send).not.toHaveBeenCalled()
})
it('waits for Privy readiness and a connected issuer wallet',()=>{
  mock.ready=false;expect(render()).toContain('Loading your session')
  mock.ready=true;mock.authenticated=true;mock.address=undefined
  expect(render()).toContain('Sign in with issuer wallet');expect(mock.client).not.toHaveBeenCalled()
})
it('does not render a previous wallet draft before scoped storage loads',()=>{
  mock.authenticated=true;expect(render()).toContain('Loading this issuer');expect(render()).not.toContain('Sign deployment')
})
