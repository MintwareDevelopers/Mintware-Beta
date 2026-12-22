'use client'

// useOpening — the live read of one market opening (GET /api/openings/[slug], polled) and the three things a
// person can do with it: pair USDC, close it once it is due, claim (their share, or a refund), and take their
// market shares out (in both tokens, from the engine). The signer is
// the wallet shown as connected (wagmi's active connector), the same rule as the market page. A slow receipt is
// "late", never "failed".

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPublicClient, createWalletClient, custom, http, maxUint256, parseAbi, parseUnits, type Hex } from 'viem'
import { useAccount } from 'wagmi'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { useMintwarePrivy } from '@/components/web2/providers'
import { describeProblem, ENGINE_ERRORS, problemKind, RevertedError, type Problem } from '@/lib/earn/problem'
import { MARKET_ENGINE_ABI } from '@/lib/web3/artifacts/marketEngine'
import { engineWithdrawGas } from '@/lib/marketEngine/gas'
import { takeOutArgs, takeOutQuote, takeOutShares, type TakeOutQuote } from '@/lib/openings/takeout'
import { OPENING_ABI, type OpeningLive } from '@/lib/openings/read'
import type { Opening } from '@/lib/openings/openings'

const RPC = 'https://base-sepolia-rpc.publicnode.com'
const ERC20 = parseAbi(['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)'])
const ENGINE = [...MARKET_ENGINE_ABI, ...ENGINE_ERRORS] as const
export type { TakeOutQuote }
export type OpeningStep = 'idle' | 'switch' | 'approve' | 'wallet' | 'sending' | 'done' | 'problem' | 'late'

/** The opening's own refusals, in the same three parts as every other problem. */
export function describeOpeningProblem(e: unknown): Problem {
  const text = JSON.stringify(e, (_k, v) => typeof v === 'bigint' ? String(v) : v) ?? String(e)
  const still = 'Still with you', none = 'Nothing was sent'
  // The opening's own refusals first: the general matcher would read WalletCapExceeded as "market full".
  if (problemKind(e) !== 'declined' && problemKind(e) !== 'gas') {
    if (/WalletCapExceeded/.test(text)) return { kind: 'full', title: 'That’s over your limit', money: still, note: none, body: 'Each wallet can pair a set amount. Try a smaller amount.' }
    if (/CapReached/.test(text)) return { kind: 'full', title: 'It’s full', money: still, note: none, body: 'The opening has reached its cap. The market can open now.' }
    if (/Closed|WrongPhase/.test(text)) return { kind: 'unknown', title: 'Pairing has closed', money: still, note: none, body: 'This opening isn’t taking USDC any more.' }
    if (/StillLocked/.test(text)) return { kind: 'unknown', title: 'Still locked', money: still, note: none, body: 'The team’s share stays locked until its unlock date. Nobody can release it early.' }
    if (/NotTeam/.test(text)) return { kind: 'unknown', title: 'Only the team can do this', money: still, note: none, body: 'Connect the wallet that put up the tokens for this opening.' }
    if (/NothingToClaim/.test(text)) return { kind: 'unknown', title: 'Nothing to claim', money: still, note: none, body: 'This wallet has nothing waiting here, or it has already claimed.' }
    if (/NotClosable/.test(text)) return { kind: 'unknown', title: 'Not due yet', money: still, note: none, body: 'It can close at the deadline, or sooner once it is full.' }
  }
  return describeProblem(e)
}

export function useOpening(o: Opening, pollMs = 12_000) {
  const { address, isConnected } = useMintwareIdentity()
  const privy = useMintwarePrivy()
  const { connector } = useAccount()
  const [live, setLive] = useState<OpeningLive | null>(null)
  const [failed, setFailed] = useState(false)
  const [step, setStep] = useState<OpeningStep>('idle')
  const [problem, setProblem] = useState<Problem | null>(null)
  const [hash, setHash] = useState<Hex | null>(null)
  const version = useRef(0)

  const load = useCallback(() => {
    if (!o.live) return Promise.resolve()
    const v = ++version.current
    return fetch(`/api/openings/${o.slug}${address ? `?account=${address}` : ''}`, { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error('opening read unavailable'); return r.json() })
      .then((d: OpeningLive) => { if (v !== version.current) return; if (d.ok) { setLive(d); setFailed(false) } else setFailed(true) })
      .catch(() => { if (v === version.current) setFailed(true) })
  }, [o.live, o.slug, address])

  useEffect(() => {
    if (!o.live) return
    void load()
    const t = setInterval(() => void load(), pollMs)
    return () => { ++version.current; clearInterval(t) }
  }, [load, pollMs, o.live])

  async function clients() {
    if (!connector || !address) throw new Error('No connected wallet')
    const eth = (await connector.getProvider()) as import('viem').EIP1193Provider
    const chain = { id: 84532, name: 'Base Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } } as const
    setStep('switch')
    try { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] }) }
    catch (e) {
      if ((e as { code?: number })?.code !== 4902) throw e
      await eth.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x14a34', chainName: 'Base Sepolia', rpcUrls: [RPC], nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 } }] })
    }
    return { signer: createWalletClient({ account: address as Hex, chain, transport: custom(eth) }), pub: createPublicClient({ chain, transport: http(RPC) }) }
  }

  function ready(): boolean {
    if (!isConnected || !address) { privy.login({ loginMethods: ['wallet', 'email'], walletChainType: 'ethereum-only' }); return false }
    return true
  }

  async function send(run: (c: Awaited<ReturnType<typeof clients>>) => Promise<Hex>) {
    setProblem(null); setHash(null)
    let sent = false
    try {
      const c = await clients()
      setStep('wallet')
      const h = await run(c)
      sent = true; setHash(h); setStep('sending')
      const rc = await c.pub.waitForTransactionReceipt({ hash: h, timeout: 90_000 })
      if (rc.status !== 'success') throw new RevertedError()
      setStep('done')
    } catch (e) {
      const p = describeOpeningProblem(e)
      if (p.kind === 'late' && !sent) { setProblem({ ...p, kind: 'offline', title: 'The network is slow', money: 'Still with you', note: 'Nothing was sent', body: 'Wait a minute, then try again.' }); setStep('problem') }
      else { setProblem(p); setStep(p.kind === 'late' ? 'late' : 'problem') }
    } finally { void load() }
  }

  async function pair(amount: string) {
    if (!ready() || !o.live || !live) return
    let atomic = 0n
    try { atomic = parseUnits(amount.replace(/,/g, '') || '0', 6) } catch { atomic = 0n }
    if (atomic <= 0n) return
    await send(async ({ signer, pub }) => {
      if (BigInt(live.account?.allowance ?? '0') < atomic) {
        setStep('approve')
        const a = await signer.writeContract({ address: live.quote, abi: ERC20, functionName: 'approve', args: [o.live!.opening, maxUint256] })
        const rc = await pub.waitForTransactionReceipt({ hash: a })
        if (rc.status !== 'success') throw new RevertedError()
        setStep('wallet')
      }
      // Simulate first: a refusal (over the limit, full, closed) is reported before anything is sent.
      await pub.simulateContract({ account: address as Hex, address: o.live!.opening, abi: OPENING_ABI, functionName: 'pair', args: [atomic] })
      return signer.writeContract({ address: o.live!.opening, abi: OPENING_ABI, functionName: 'pair', args: [atomic] })
    })
  }

  async function close() {
    if (!ready() || !o.live) return
    await send(async ({ signer, pub }) => {
      await pub.simulateContract({ account: address as Hex, address: o.live!.opening, abi: OPENING_ABI, functionName: 'close' })
      return signer.writeContract({ address: o.live!.opening, abi: OPENING_ABI, functionName: 'close' })
    })
  }

  async function claim() {
    if (!ready() || !o.live) return
    await send(async ({ signer, pub }) => {
      await pub.simulateContract({ account: address as Hex, address: o.live!.opening, abi: OPENING_ABI, functionName: 'claim' })
      return signer.writeContract({ address: o.live!.opening, abi: OPENING_ABI, functionName: 'claim' })
    })
  }

  /** The team puts up its tokens: approve exactly the opening's amount, then commit. Only the team's wallet can. */
  async function commit() {
    if (!ready() || !o.live || !live) return
    await send(async ({ signer, pub }) => {
      const need = BigInt(live.teamTokens)
      const allowed = await pub.readContract({ address: live.token, abi: ERC20, functionName: 'allowance', args: [address as Hex, o.live!.opening] }) as bigint
      if (allowed < need) {
        setStep('approve')
        const a = await signer.writeContract({ address: live.token, abi: ERC20, functionName: 'approve', args: [o.live!.opening, need] })
        const rc = await pub.waitForTransactionReceipt({ hash: a })
        if (rc.status !== 'success') throw new RevertedError()
        setStep('wallet')
      }
      await pub.simulateContract({ account: address as Hex, address: o.live!.opening, abi: OPENING_ABI, functionName: 'commit' })
      return signer.writeContract({ address: o.live!.opening, abi: OPENING_ABI, functionName: 'commit' })
    })
  }

  /** The team's settlement: its tokens back if it didn't open, or its locked shares once the lock ends. */
  async function claimTeam() {
    if (!ready() || !o.live) return
    await send(async ({ signer, pub }) => {
      await pub.simulateContract({ account: address as Hex, address: o.live!.opening, abi: OPENING_ABI, functionName: 'claimTeam' })
      return signer.writeContract({ address: o.live!.opening, abi: OPENING_ABI, functionName: 'claimTeam' })
    })
  }

  /** What a take-out of this share of the wallet's market shares returns, by simulating it. Nothing is sent. */
  async function quoteTakeOut(fraction: 1 | 0.5): Promise<TakeOutQuote | null> {
    if (!address || !live?.account) return null
    const shares = takeOutShares(BigInt(live.account.shares), fraction)
    if (shares <= 0n) return null
    const pub = createPublicClient({ transport: http(RPC) })
    const { result } = await pub.simulateContract({ account: address as Hex, address: live.engine, abi: ENGINE, functionName: 'withdraw', args: [shares, address as Hex, 0n, 0n] })
    return takeOutQuote(shares, result as readonly [bigint, bigint, bigint], live.quote, live.token)
  }

  /** Take the previewed shares out, refusing if prices moved more than the tolerance since the preview. */
  async function takeOut(q: TakeOutQuote) {
    if (!ready() || !live) return
    const args = takeOutArgs(q, address as Hex, live.quote, live.token)
    await send(async ({ signer, pub }) => {
      await pub.simulateContract({ account: address as Hex, address: live.engine, abi: ENGINE, functionName: 'withdraw', args })
      const gas = engineWithdrawGas(await pub.estimateContractGas({ account: address as Hex, address: live.engine, abi: ENGINE, functionName: 'withdraw', args }))
      return signer.writeContract({ address: live.engine, abi: ENGINE, functionName: 'withdraw', args, gas })
    })
  }

  const busy = ['switch', 'approve', 'wallet', 'sending'].includes(step)
  return { live, failed, step, busy, problem, hash, address, isConnected, pair, close, claim, commit, claimTeam, quoteTakeOut, takeOut, reload: load }
}
