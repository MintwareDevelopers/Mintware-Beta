import { concat, decodeAbiParameters, encodeAbiParameters, erc20Abi, type Address, type Hex, type PublicClient } from 'viem'
import { RWA_WRAPPER_ABI as abi } from '@/lib/web3/artifacts/mintwareRwaWrapper'
import { holderRedemptionStatus } from '../redemption/holder-status'
import type { HolderListing } from './listing'
import type { HolderAction } from './transactions'

export type HolderState = {
  decimals: number; underlyingBalance: bigint; balance: bigint; allowance: bigint; backingRatio: bigint
  mode: number; approved: boolean; frozen: boolean; underlyingFrozen: boolean; custodyFrozen: boolean; paused: boolean; requestsPaused: boolean
  pending: bigint; claimable: bigint; claimableAssets: bigint; since: number | null; claimed: boolean; now: number; block: bigint
}
export async function readHolderState(client: PublicClient, listing: HolderListing, holder: Address): Promise<HolderState> {
  if (await client.getChainId() !== listing.chainId) throw Error('Wrong chain')
  const head = await client.getBlock()
  const c = { address: listing.address, abi, blockNumber: head.number }
  const t = { address: listing.underlying, abi: erc20Abi, blockNumber: head.number }
  const [underlying, decimals, underlyingBalance, balance, allowance, backingRatio, mode, approved, frozen, requestsPaused, pending, claimable, claimableAssets, pauseSelector, freezeSelector] = await Promise.all([
    client.readContract({ ...c, functionName: 'underlying' }),
    client.readContract({ ...t, functionName: 'decimals' }),
    client.readContract({ ...t, functionName: 'balanceOf', args: [holder] }),
    client.readContract({ ...c, functionName: 'balanceOf', args: [holder] }),
    client.readContract({ ...t, functionName: 'allowance', args: [holder, listing.address] }),
    client.readContract({ ...c, functionName: 'backingRatio' }),
    client.readContract({ ...c, functionName: 'redemptionMode' }),
    client.readContract({ ...c, functionName: 'approved', args: [holder] }),
    client.readContract({ ...c, functionName: 'frozen', args: [holder] }),
    client.readContract({ ...c, functionName: 'requestsPaused' }),
    client.readContract({ ...c, functionName: 'pendingRedeemRequest', args: [0n, holder] }),
    client.readContract({ ...c, functionName: 'claimableRedeemRequest', args: [0n, holder] }),
    client.readContract({ ...c, functionName: 'claimableRedeemAssets', args: [holder] }),
    client.readContract({ ...c, functionName: 'pauseSelector' }),
    client.readContract({ ...c, functionName: 'freezeSelector' }),
  ])
  if (underlying.toLowerCase() !== listing.underlying.toLowerCase() || ![0, 1].includes(mode)) throw Error('Wrapper binding mismatch')
  const control = async (selector: Hex, account?: Address) => {
    if (selector === '0x00000000') return false
    const result = await client.call({ to: underlying, blockNumber: head.number, data: account ? concat([selector, encodeAbiParameters([{type:'address'}], [account])]) : selector })
    if (!result.data) throw Error('Control unavailable')
    return decodeAbiParameters([{type:'bool'}], result.data)[0]
  }
  const [paused, underlyingFrozen, custodyFrozen] = await Promise.all([control(pauseSelector), control(freezeSelector, holder), control(freezeSelector, listing.address)])
  // Replay the holder's pooled queue from deployment; no localStorage dates or invented per-lot deadlines.
  let queue = 0n, since: number | null = null, claimed = false
  for (let start = BigInt(listing.deployBlock); mode === 1 && start <= head.number; start += 2000n) {
    const logs = await client.getContractEvents({ address: listing.address, abi, fromBlock: start, toBlock: start + 1999n < head.number ? start + 1999n : head.number, strict: true })
    for (const log of logs.sort((a,b) => a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1)) {
      if (log.removed) throw Error('History changed')
      if ((log.eventName === 'RedeemRequest' || log.eventName === 'RedeemFulfilled' || log.eventName === 'RedeemCancelled') && log.args.controller.toLowerCase() === holder.toLowerCase()) {
        if (log.eventName === 'RedeemRequest') {
          if (queue === 0n) {
            const block = await client.getBlock({blockNumber: log.blockNumber})
            if (block.hash !== log.blockHash) throw Error('History changed')
            since = Number(block.timestamp)
          }
          queue += log.args.shares
        } else queue -= log.args.shares
        if (queue < 0n) throw Error('Incomplete request history')
        if (queue === 0n) since = null
      }
      if (log.eventName === 'Withdraw' && log.args.owner.toLowerCase() === holder.toLowerCase()) claimed = true
    }
  }
  if (queue !== pending || (await client.getBlock({blockNumber: head.number})).hash !== head.hash) throw Error('Incomplete request history')
  return {decimals, underlyingBalance, balance, allowance, backingRatio, mode, approved, frozen, underlyingFrozen, custodyFrozen, paused, requestsPaused, pending, claimable, claimableAssets, since, claimed, now: Number(head.timestamp), block: head.number}
}
export function actionBlocker(s: HolderState, action: HolderAction, amount: bigint): string | null {
  if (s.frozen || s.underlyingFrozen || s.custodyFrozen) return 'Account or wrapper custody is frozen by the issuer.'
  if (amount <= 0n) return 'Enter an amount greater than zero.'
  // RequestsPaused does not block fulfilled claims. Underlying transfer restrictions may still do so.
  if (action !== 'claim' && s.paused) return 'The underlying token is paused.'
  if (action === 'approve' || action === 'mint') {
    if (!s.approved) return 'Your wallet is not admitted. Contact the issuer.'
    if (s.backingRatio < 10000n) return 'Wrapping is unavailable while backing is below outstanding shares.'
    if (amount > s.underlyingBalance) return 'Insufficient underlying balance.'
    if (action === 'mint' && s.allowance < amount) return 'Complete step 1: approve the underlying token.'
  }
  if (action === 'request') {
    if (s.mode !== 1) return 'This wrapper uses instant redemption.'
    if (s.requestsPaused) return 'New redemption requests are paused.'
    if (s.pending > 0n) return 'Request pending. Wait for issuer fulfilment before requesting again.'
  }
  if (action === 'unwrap' && s.mode !== 0) return 'This wrapper requires an async redemption request.'
  if ((action === 'request' || action === 'unwrap') && amount > s.balance) return 'Insufficient wX balance.'
  if (action === 'claim' && (s.mode !== 1 || amount > s.claimable)) return 'No fulfilled shares are available to claim.'
  return null
}
export function redemptionStatus(s: HolderState, listing: HolderListing) {
  return holderRedemptionStatus(s.pending, s.claimable, s.since, s.now, listing.noticeSeconds, s.claimed)
}
