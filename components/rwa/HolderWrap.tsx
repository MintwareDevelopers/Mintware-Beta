'use client'
import { useRef, useState } from 'react'
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from 'wagmi'
import { useMintwarePrivy } from '@/components/web2/providers'
import { useQuery } from '@tanstack/react-query'
import { formatUnits, parseUnits } from 'viem'
import type { HolderListing } from '@/lib/agentic/holder/listing'
import { actionBlocker, readHolderState, redemptionStatus } from '@/lib/agentic/holder/state'
import { holderError, holderTransaction, type HolderAction } from '@/lib/agentic/holder/transactions'

export function HolderWrap({ listing }: { listing: HolderListing }) {
  const { address, chainId } = useAccount()
  const privy = useMintwarePrivy()
  const client = usePublicClient({ chainId: listing.chainId })
  const { switchChainAsync } = useSwitchChain()
  const { writeContractAsync } = useWriteContract()
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [message, setMessage] = useState('')
  const query = useQuery({ queryKey: ['holder-wrapper', listing.chainId, listing.address, address],
    queryFn: () => readHolderState(client!, listing, address!), enabled: !!client && !!address,
    refetchInterval: 15000, retry: false })
  const state = query.data
  let units = 0n
  try {
    // Reject excess precision instead of silently rounding wallet amounts.
    if (state && /^\d+(\.\d+)?$/.test(amount) && (amount.split('.')[1]?.length ?? 0) <= state.decimals) units = parseUnits(amount, state.decimals)
  } catch { /* Invalid input keeps actions disabled. */ }
  const run = async (action: HolderAction) => {
    if (!address || !client || inFlight.current) return
    inFlight.current = true
    setBusy(true); setMessage('Checking current chain state…')
    try {
      if (chainId !== listing.chainId) throw Error('Wrong network')
      const fresh = await readHolderState(client, listing, address)
      const value = action === 'claim' ? fresh.claimable : units
      const blocked = actionBlocker(fresh, action, value)
      if (blocked) { setMessage(blocked); return }
      const tx = holderTransaction(listing, address, action, value)
      await client.simulateContract(tx)
      setMessage('Confirm this testnet transaction in your wallet.')
      const hash = await writeContractAsync(tx)
      setMessage(`Waiting for confirmation: ${hash}`)
      const receipt = await client.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw Error('Transaction reverted')
      setMessage(action === 'approve' ? 'Approval confirmed. Continue to step 2 to mint.' : 'Transaction confirmed on testnet.')
      await query.refetch()
    } catch (error) { setMessage(holderError(error)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  const button = (action: HolderAction, label: string) => {
    const blocker = state ? actionBlocker(state, action, action === 'claim' ? state.claimable : units) : 'Waiting for chain state.'
    return <div className="space-y-1"><button className="mw-btn disabled:opacity-40" disabled={busy || !!blocker || query.isError || chainId !== listing.chainId} onClick={() => void run(action)}>{label}</button>{blocker ? <p className="text-sm text-ink-mid">{blocker}</p> : null}</div>
  }
  if (!address) return <div><button disabled={!privy.enabled || !privy.ready} onClick={() => privy.authenticated ? privy.connectWallet() : privy.login()} className="mw-btn disabled:opacity-40">Connect holder wallet</button>{!privy.enabled ? <p>Wallet connection is unavailable.</p> : null}</div>
  const status = state ? redemptionStatus(state, listing) : null
  const display = (value: bigint) => formatUnits(value, state!.decimals)
  return <div className="space-y-6 text-ink">
    <p className="break-all text-sm">Holder wallet: {address}<br />Testnet wrapper: {listing.address}</p>
    {chainId !== listing.chainId ? <button className="rounded-lg border px-4 py-2" onClick={() => void switchChainAsync({chainId: listing.chainId}).catch(e => setMessage(holderError(e)))}>Switch to Base Sepolia testnet</button> : null}
    <p role="status" aria-live="polite">{message}</p>
    {query.isError ? <p role="alert">Chain state unavailable. Actions are disabled. <button onClick={() => void query.refetch()}>Retry reads</button></p> : null}
    {!state ? <p>Reading chain state…</p> : <>
      <dl className="grid grid-cols-2 gap-4 rounded-[24px] mw-raise-sm p-5">
        <div><dt>Underlying test tokens</dt><dd>{display(state.underlyingBalance)}</dd></div>
        <div><dt>wX test tokens</dt><dd>{display(state.balance)}</dd></div>
        <div><dt>Backing ratio</dt><dd>{formatUnits(state.backingRatio, 2)}%</dd></div>
        <div><dt>Chain controls</dt><dd>Underlying: {state.paused ? 'paused' : 'not paused'}; new requests: {state.requestsPaused ? 'paused' : 'not paused'}; account/custody: {state.frozen || state.underlyingFrozen || state.custodyFrozen ? 'frozen' : 'not frozen'}</dd></div>
      </dl>
      <p className="text-sm">Observed at block {String(state.block)}. Balances and status refresh every 15 seconds.</p>
      <label className="block">Amount of test tokens<input className="mt-2 block w-full rounded-lg border p-3" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" /></label>
      <section className="space-y-3 rounded-[24px] mw-raise-sm p-5"><h2 className="text-xl font-semibold">Wrap</h2><p>Two wallet steps. Approval allows this wrapper to use the entered underlying amount. Mint exchanges that amount for wX.</p>{button('approve', '1. Approve underlying')}{button('mint', '2. Mint wX')}</section>
      {state.mode === 0 ? <section className="space-y-3 rounded-[24px] mw-raise-sm p-5"><h2 className="text-xl font-semibold">Instant unwrap</h2><p>Redeem wX for underlying at the current backing ratio. Issuer controls still apply.</p>{button('unwrap', 'Unwrap')}</section> : <section className="space-y-3 rounded-[24px] mw-raise-sm p-5">
        <h2 className="text-xl font-semibold">Request redemption</h2>
        <p>48-hour notice is issuer policy, not a contract-enforced delay. Fulfilment requires issuer action. Pending shares remain exposed to backing changes.</p>
        {button('request', 'Request redemption')}
        <ol className="list-inside list-decimal space-y-2"><li>Requested — {display(state.pending)} wX pending</li><li>Notice period {status?.noticeEnd ? `(ends ${new Date(status.noticeEnd * 1000).toISOString()})` : '— no active notice date'}</li><li>Fulfilled by issuer — {display(state.claimable)} wX available</li><li>Claim — {display(state.claimableAssets)} underlying available</li></ol>
        <p className="text-sm">Notice dates use the oldest continuously pending queue; partial fulfilment does not restart notice.</p>
        <p aria-live="polite">Redemption agent: {status?.message}</p>
        {button('claim', 'Claim fulfilled amount')}
      </section>}
    </>}
  </div>
}
