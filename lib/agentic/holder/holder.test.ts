import { afterEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, existsSync } from 'node:fs'
import { RWA_WRAPPER_ABI } from '@/lib/web3/artifacts/mintwareRwaWrapper'
import { holderListing, type HolderListing } from './listing'
import { actionBlocker, readHolderState, redemptionStatus, type HolderState } from './state'
import { holderTransaction, holderError } from './transactions'
import Page from '@/app/app/(personal)/rwas/wrap/[wrapper]/page'
vi.mock('next/navigation', () => ({notFound: () => {throw Error('404')}}))
vi.mock('@/components/rwa/HolderWrap', () => ({HolderWrap: () => 'holder actions'}))
const holder = '0x0000000000000000000000000000000000000001'
const listing: HolderListing = {id:'base-test-rwa-wrapper',address:'0x0000000000000000000000000000000000000002',underlying:'0x0000000000000000000000000000000000000003',chainId:84532,deployBlock:1,noticeSeconds:172800}
const base: HolderState = { decimals:6, underlyingBalance:100n,balance:50n,allowance:0n,backingRatio:10000n,mode:1,approved:true,frozen:false,underlyingFrozen:false,custodyFrozen:false,paused:false,requestsPaused:false,pending:0n,claimable:0n,claimableAssets:0n,since:null,claimed:false,now:200,block:5n }
afterEach(() => vi.unstubAllEnvs())
it('gates on an exact server flag and renders the deployed testnet wrapper', async () => {
  for (const value of [undefined, 'false', '1', 'TRUE']) {
    vi.stubEnv('AGENTIC_WRAP_UI_ENABLED',value)
    await expect(Page({params:Promise.resolve({wrapper:listing.id})})).rejects.toThrow('404')
  }
  vi.stubEnv('AGENTIC_WRAP_UI_ENABLED','true')
  const html = renderToStaticMarkup(await Page({params:Promise.resolve({wrapper:listing.id})}))
  // T57 is broadcast (2026-12-15), so the catalogued record renders the wallet panel, still labelled testnet.
  expect(html).toContain('holder actions'); expect(html).toContain('TESTNET ONLY')
  expect(html).not.toContain('Not deployed yet')
  expect(holderListing(listing.id, {status:'pending-broadcast'})).toBe('pending')
  await expect(Page({params:Promise.resolve({wrapper:holder})})).rejects.toThrow('404')
})
it('lists only explicitly catalogued, deployed testnet wrappers', () => {
  // Real record: T57 broadcast 2026-12-15.
  expect(holderListing(listing.id)).toMatchObject({address:'0xf41Ae71C0a88EfBf567d9F001fa4c01f67e12f65', underlying:'0x5567Be556d350B59fA029Fd602A6d0B5Ef26Da91', chainId:84532})
  expect(holderListing(listing.id,{...listing,status:'testnet'})).toEqual(listing)
  for (const status of ['live','deprecated','testnet, internal-audit-only']) expect(holderListing(listing.id,{...listing,status})).toBeNull()
  expect(holderListing('unknown',{...listing,status:'testnet'})).toBeNull()
  expect(holderListing(listing.id,{...listing,status:'testnet',address:null})).toBeNull()
})
it('keeps the browser ABI identical to the repository artifact', context => {
  const artifact = 'contracts-v4/out/MintwareRwaWrapper.sol/MintwareRwaWrapper.json'
  // Compiled artifacts are untracked; CI's Vitest job has no Forge build. Run wherever contracts are built.
  if (!existsSync(artifact)) { console.warn('SKIP: wrapper artifact absent; ABI parity not run'); context.skip(); return }
  expect(RWA_WRAPPER_ABI).toEqual(JSON.parse(readFileSync(artifact,'utf8')).abi)
})
it('models approval, mint, instant unwrap, pending request, partial fulfilment and claim', () => {
  expect(actionBlocker(base,'approve',10n)).toBeNull()
  expect(actionBlocker(base,'mint',10n)).toContain('step 1')
  expect(actionBlocker({...base,allowance:10n},'mint',10n)).toBeNull()
  expect(actionBlocker(base,'unwrap',10n)).toContain('async')
  expect(actionBlocker({...base,mode:0},'unwrap',10n)).toBeNull()
  expect(actionBlocker(base,'request',10n)).toBeNull()
  expect(actionBlocker({...base,pending:10n},'request',10n)).toContain('Request pending')
  expect(actionBlocker({...base,requestsPaused:true},'request',10n)).toContain('paused')
  expect(actionBlocker({...base,claimable:10n,requestsPaused:true,paused:true},'claim',10n)).toBeNull()
  expect(actionBlocker(base,'claim',10n)).toContain('No fulfilled')
  expect(redemptionStatus({...base,pending:10n,since:100},listing)).toMatchObject({noticeEnd:172900,message:expect.stringContaining('underway')})
  expect(redemptionStatus({...base,pending:10n,since:100,now:172900},listing).message).toContain('Waiting for the issuer')
  expect(redemptionStatus({...base,pending:5n,claimable:5n,since:100},listing).message).toContain('part of')
  expect(redemptionStatus({...base,claimed:true},listing).message).toContain('Claim completed')
  expect(actionBlocker({...base,frozen:true},'claim',10n)).toContain('frozen')
  expect(actionBlocker(base,'request',51n)).toContain('Insufficient')
  expect(actionBlocker({...base,approved:false},'mint',10n)).toContain('not admitted')
  expect(actionBlocker({...base,backingRatio:9999n},'approve',10n)).toContain('backing')
})
it('binds every builder to the holder and formats contract errors', () => {
  for (const action of ['approve','mint','unwrap','request','claim'] as const) {
    const tx = holderTransaction(listing,holder,action,10n)
    expect(tx.account).toBe(holder); expect(tx.chainId).toBe(84532)
    expect(tx.args).toEqual(action === 'approve' ? [listing.address,10n] : action === 'mint' ? [10n,holder] : [10n,holder,holder])
  }
  expect(() => holderTransaction(listing,holder,'mint',0n)).toThrow()
  expect(holderError(Error('WrapperFrozen'))).toContain('frozen')
  expect(holderError(Error('UnderlyingPaused'))).toContain('paused')
  expect(holderError(Error('ERC20InsufficientBalance'))).toContain('Insufficient')
})
it('reads a pinned mocked chain snapshot and fails closed on mismatches', async () => {
  const values: Record<string,unknown> = {underlying:listing.underlying,decimals:6,allowance:10n,backingRatio:10000n,redemptionMode:1,approved:true,frozen:false,requestsPaused:false,pendingRedeemRequest:0n,claimableRedeemRequest:0n,claimableRedeemAssets:0n,pauseSelector:'0x00000000',freezeSelector:'0x00000000'}
  const readContract = vi.fn(async ({functionName,address}: {functionName:string;address:string}) => functionName === 'balanceOf' ? address === listing.address ? 50n : 100n : values[functionName])
  const client = {getChainId:async()=>84532,getBlock:async()=>({number:5n,hash:'0x123',timestamp:200n}),readContract,getContractEvents:async()=>[]}
  const state = await readHolderState(client as never,listing,holder)
  expect(state).toEqual({...base,allowance:10n})
  expect(readContract.mock.calls.every(([call]) => (call as {blockNumber?:bigint}).blockNumber === 5n)).toBe(true)
  values.underlying = holder
  await expect(readHolderState(client as never,listing,holder)).rejects.toThrow('binding')
  values.underlying = listing.underlying; values.pendingRedeemRequest = 1n
  await expect(readHolderState(client as never,listing,holder)).rejects.toThrow('history')
})
