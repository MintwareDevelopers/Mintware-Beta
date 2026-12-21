'use client'

// useMarket — the money path for one market, moved out of the former V1PoolDetail screen. The order of checks is
// unchanged and must stay so:
//   · Funds go ONLY to the engine /api/gateway/meta returns for the pool id in the URL, from the verified registry.
//   · Every move is simulated first and sent with a 1% floor; below the floor the contract reverts and nothing moves.
//   · The signer comes from the wallet shown as connected (wagmi's active connector), never window.ethereum.
//   · A retired market can't take money in but can always be taken out of.
//   · After it is mined, the wallet signs a free message so the move shows in history. Failing that step never
//     reads as a failed move.
// Added here: a slow receipt is "late", never "failed" (it may still go through), and partial exits are reported.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { createPublicClient, createWalletClient, custom, formatUnits, http, parseEventLogs, parseUnits } from 'viem'
import { useAccount } from 'wagmi'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { useMintwarePrivy } from '@/components/web2/providers'
import { chainLabel, marketChain } from '@/lib/chains/marketChains'
import type { LiveMarket } from '@/app/api/gateway/markets/route'
import { MARKET_ENGINE_ABI } from '@/lib/web3/artifacts/marketEngine'
import { buildGatewayDepositMessage, buildGatewayWithdrawMessage } from '@/lib/web3/signedActionMessages'
import { engineWithdrawGas } from '@/lib/marketEngine/gas'
import { applyToleranceBps } from '@/lib/marketEngine/math'
import { describeProblem, ENGINE_ERRORS, problemKind, RevertedError, type Problem } from '@/lib/earn/problem'
import { pairSymbols, testMoneyFor, tokenName } from '@/lib/earn/labels'
import { jobStore } from './job'

export const SLIPPAGE_TOLERANCE_BPS = 100
const ENGINE = [...MARKET_ENGINE_ABI, ...ENGINE_ERRORS] as const
type Hex = `0x${string}`

export type Meta = {
  positionManager: Hex; engineAddress?: Hex; poolAddress: string; pairLabel: string | null; chainId: number; rpcUrl: string
  token0?: Hex; token1?: Hex; token0Decimals?: number; token1Decimals?: number; usdg: Hex | null; quoteAsset?: Hex
  pairedDecimals: number | null; feePips: number | null; inRange?: boolean | null; source: 'registry' | 'env-fallback'; live: boolean
}
export type Position = { shares: string; positionValueAtomic: string | null; costBasisAtomic?: string | null; unrealizedPnlAtomic?: string | null }
export type Step = 'idle' | 'quote' | 'switch' | 'approve' | 'review' | 'wallet' | 'sending' | 'record' | 'done' | 'record_failed' | 'problem' | 'late' | 'minting'
export type Review =
  | { kind: 'deposit'; amountAtomic: bigint; estShares: bigint; minShares: bigint }
  | { kind: 'withdraw'; sharesToBurn: bigint; estQuote: bigint; estPaired: bigint; minQuote: bigint; minPaired: bigint }
export type Result = { kind: 'deposit' | 'withdraw'; hash: Hex; quote: bigint; paired: bigint; partial: boolean }
type Pending = { kind: 'deposit' | 'withdraw'; txHash: Hex; asked?: bigint }

const ERC20 = [
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 's', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [] },
] as const
const FAUCET = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'token', type: 'address' }, { name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ type: 'uint256' }] }] as const

export function useMarket(slug: string) {
  const { address, isConnected } = useMintwareIdentity()
  const privy = useMintwarePrivy()
  const { connector } = useAccount()
  const [meta, setMeta] = useState<Meta | null>(null)
  const [metaState, setMetaState] = useState<'loading' | 'ok' | 'not_live' | 'unavailable'>('loading')
  const [live, setLive] = useState<LiveMarket | null>(null)
  const [pos, setPos] = useState<Position | null>(null)
  const [posState, setPosState] = useState<'idle' | 'loading' | 'ok' | 'failed'>('idle')
  const [amount, setAmount] = useState('')
  const [pct, setPct] = useState(100)
  const [step, setStep] = useState<Step>('idle')
  const [review, setReview] = useState<Review | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [wallet, setWallet] = useState<{ dollars: bigint; gas: bigint } | null>(null)
  const [jobId, setJobId] = useState(0)

  const decoded = useMemo(() => decodeURIComponent(slug).toLowerCase(), [slug])
  const search = useSearchParams()
  const pm = search.get('pm')
  const pmQuery = pm ? `&pm=${encodeURIComponent(pm)}` : ''
  const pairLabel = meta?.pairLabel ?? live?.pairLabel ?? search.get('pair') ?? null
  const [base, quoteGuess] = pairSymbols(pairLabel)
  const quote = live?.quoteSymbol ?? quoteGuess
  const name = tokenName(base)
  const href = `/app/markets/${encodeURIComponent(decoded)}${pairLabel ? `?pair=${encodeURIComponent(pairLabel)}${pmQuery}` : ''}`

  const quoteIs0 = !!meta?.quoteAsset && meta.quoteAsset.toLowerCase() === meta.token0?.toLowerCase()
  const quoteDecimals = (quoteIs0 ? meta?.token0Decimals : meta?.token1Decimals) ?? 6
  const chainId = meta?.chainId ?? live?.chainId ?? null
  const explorer = marketChain(chainId ?? undefined)?.explorer ?? null
  const testMoney = testMoneyFor(chainId, meta?.quoteAsset ?? meta?.usdg)

  const loadMeta = useCallback(() => {
    setMetaState('loading')
    fetch(`/api/gateway/meta?pool=${encodeURIComponent(slug)}${pmQuery}`).then(async (r) => {
      const d = await r.json().catch(() => null)
      if (r.ok && d?.success) { setMeta(d.meta); setMetaState('ok') }
      else { setMeta(null); setMetaState(r.status === 404 ? 'not_live' : 'unavailable') }
    }).catch(() => { setMeta(null); setMetaState('unavailable') })
    fetch('/api/gateway/markets').then((r) => r.json()).then((d) => {
      const list: LiveMarket[] = d?.success && Array.isArray(d.markets) ? d.markets : []
      setLive(list.find((x) => x.poolAddress.toLowerCase() === decoded) ?? null)
    }).catch(() => {})
  }, [slug, decoded, pmQuery])
  useEffect(() => { loadMeta() }, [loadMeta])

  const fetchPosition = useCallback(async (): Promise<Position | null> => {
    if (!address) { setPos(null); setPosState('idle'); return null }
    try {
      const d = await (await fetch(`/api/gateway/position?address=${address}&pool=${encodeURIComponent(slug)}${pmQuery}`)).json()
      if (!d?.success) { setPosState('failed'); return null }
      setPos(d.position); setPosState('ok')
      return d.position
    } catch { setPosState('failed'); return null }
  }, [address, slug, pmQuery])
  useEffect(() => { setPosState(address ? 'loading' : 'idle'); void fetchPosition() }, [fetchPosition, address])

  const fetchWallet = useCallback(async () => {
    if (!address || !meta?.usdg) { setWallet(null); return }
    try {
      const pub = createPublicClient({ transport: http(meta.rpcUrl) })
      const [dollars, gas] = await Promise.all([
        pub.readContract({ address: meta.usdg, abi: ERC20, functionName: 'balanceOf', args: [address as Hex] }),
        pub.getBalance({ address: address as Hex }),
      ])
      setWallet({ dollars: BigInt(dollars), gas })
    } catch { setWallet(null) }
  }, [address, meta])
  useEffect(() => { void fetchWallet() }, [fetchWallet])

  const shares = pos?.shares != null ? BigInt(pos.shares) : 0n
  const hasPos = shares > 0n
  const matches = !!meta && meta.poolAddress.toLowerCase() === decoded
  const canDeposit = matches && !!meta?.usdg && (meta!.source === 'registry' ? meta!.live : true)
  const canWithdraw = matches
  const lending = live?.lending === undefined ? 'unknown' as const : live.lending // not read yet is not the same as 'doesn’t lend'
  const lends = lending !== null && lending !== 'unknown'
  const busy = ['quote', 'switch', 'approve', 'wallet', 'sending', 'record', 'minting'].includes(step)

  async function clients(mm: Meta) {
    if (!connector) throw new Error('No connected wallet')
    const eth = (await connector.getProvider()) as import('viem').EIP1193Provider
    const chain = { id: mm.chainId, name: chainLabel(mm.chainId), nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [mm.rpcUrl] } } } as const
    return { eth, chain, signer: createWalletClient({ account: address as Hex, chain, transport: custom(eth) }), pub: createPublicClient({ chain, transport: http(mm.rpcUrl) }) }
  }
  async function ensureChain(eth: import('viem').EIP1193Provider, mm: Meta) {
    const hex = `0x${mm.chainId.toString(16)}` as Hex
    try { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] }) }
    catch (e) {
      if ((e as { code?: number })?.code !== 4902) throw e
      await eth.request({ method: 'wallet_addEthereumChain', params: [{ chainId: hex, chainName: chainLabel(mm.chainId), rpcUrls: [mm.rpcUrl], nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 } }] })
    }
  }
  function connect() { privy.login({ loginMethods: ['wallet', 'email'], walletChainType: 'ethereum-only' }) }
  function ready(): boolean { if (!isConnected || !address) { connect(); return false } return true }
  /** `sentId` is set only once a move itself may be on its way; an approval or a price check never is. */
  function fail(e: unknown, sentId?: number) {
    let p = describeProblem(e)
    if (p.kind === 'late' && sentId === undefined) p = { kind: 'offline', title: 'The network is slow', money: 'Still with you', note: 'Nothing was put in or taken out', body: 'Wait a minute, then try again.' }
    setProblem(p); setStep(p.kind === 'late' ? 'late' : 'problem'); setReview(null)
    if (sentId !== undefined) jobStore.set(sentId, { phase: p.kind === 'late' ? 'late' : 'problem', title: p.title })
  }

  /** When the lender can't be read the engine refuses without a reason, so ask the engine for its value: that
   *  read does name the lender. Returns the clearer error, or the original one. */
  async function explain(e: unknown): Promise<unknown> {
    if (problemKind(e) !== 'unknown' || !meta) return e
    try { await (await clients(meta)).pub.readContract({ address: meta.engineAddress ?? meta.positionManager, abi: ENGINE, functionName: 'totalNav' }) }
    catch (why) { if (problemKind(why) === 'lender') return why }
    return e
  }

  // The receipt decides what really happened: amounts come from the engine's own event, not from the estimate.
  async function settle(kind: 'deposit' | 'withdraw', hash: Hex, mm: Meta, id: number, asked?: bigint) {
    const { pub } = await clients(mm)
    setPending({ kind, txHash: hash, asked })
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 })
    if (rc.status !== 'success') { setPending(null); throw new RevertedError() }
    const engine = (mm.engineAddress ?? mm.positionManager).toLowerCase()
    const logs = parseEventLogs({ abi: MARKET_ENGINE_ABI, logs: rc.logs, eventName: kind === 'deposit' ? 'Deposited' : 'Withdrawn' }).filter((l) => l.address.toLowerCase() === engine)
    const args = logs[0]?.args as { amount0?: bigint; amount1?: bigint; sharesBurned?: bigint } | undefined
    const a0 = args?.amount0 ?? 0n, a1 = args?.amount1 ?? 0n
    setResult({ kind, hash, quote: quoteIs0 ? a0 : a1, paired: quoteIs0 ? a1 : a0, partial: kind === 'withdraw' && asked != null && args?.sharesBurned != null && args.sharesBurned < asked })
    jobStore.set(id, { phase: 'done' })
    setReview(null); setProblem(null); setAmount('')
    await record(kind, hash, mm)
  }
  async function record(kind: 'deposit' | 'withdraw', txHash: Hex, mm: Meta) {
    setStep('record')
    try {
      const { signer } = await clients(mm)
      const issuedAt = Date.now()
      const authMessage = (kind === 'deposit' ? buildGatewayDepositMessage : buildGatewayWithdrawMessage)({ address: address!, txHash, pool: mm.poolAddress, issuedAt })
      const authSignature = await signer.signMessage({ account: address as Hex, message: authMessage })
      const res = await fetch(`/api/gateway/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address, txHash, pool: mm.poolAddress, authMessage, authSignature, issuedAt }) })
      const d = await res.json().catch(() => null)
      if (!res.ok || !d?.success) throw new Error(d?.error ?? `record_failed_${res.status}`)
      setStep('done'); setPending(null)
    } catch { setStep('record_failed') }
    finally { void fetchPosition(); void fetchWallet() }
  }

  async function reviewDeposit() {
    setProblem(null); setResult(null)
    if (!ready() || !meta || !canDeposit) return
    let atomic = 0n
    try { atomic = parseUnits(amount || '0', quoteDecimals) } catch { atomic = 0n }
    if (atomic <= 0n) return
    setStep('quote')
    try {
      const { eth, signer, pub } = await clients(meta)
      const target = meta.engineAddress ?? meta.positionManager
      setStep('switch'); await ensureChain(eth, meta)
      const allowance = await pub.readContract({ address: meta.usdg!, abi: ERC20, functionName: 'allowance', args: [address as Hex, target] })
      if (BigInt(allowance) < atomic) {
        setStep('approve')
        const h = await signer.writeContract({ address: meta.usdg!, abi: ERC20, functionName: 'approve', args: [target, atomic] })
        const rc = await pub.waitForTransactionReceipt({ hash: h })
        if (rc.status !== 'success') throw new RevertedError()
      }
      setStep('quote')
      const sim = await pub.simulateContract({ address: target, abi: ENGINE, functionName: 'deposit', account: address as Hex, args: [quoteIs0 ? atomic : 0n, quoteIs0 ? 0n : atomic, 1n] }) // the engine rejects a zero floor
      const estShares = BigInt(sim.result)
      if (estShares <= 0n) throw new Error('too small')
      setReview({ kind: 'deposit', amountAtomic: atomic, estShares, minShares: applyToleranceBps(estShares, SLIPPAGE_TOLERANCE_BPS) })
      setStep('review')
    } catch (e) { fail(await explain(e)) }
  }
  async function confirmDeposit() {
    if (!meta || !meta.usdg || review?.kind !== 'deposit') return
    const id = jobStore.start({ kind: 'in', label: `${fmt(review.amountAtomic)} ${quote}`, market: name, href, phase: 'wallet' }); setJobId(id)
    try {
      const { eth, signer } = await clients(meta)
      setStep('wallet'); await ensureChain(eth, meta)
      const hash = await signer.writeContract({ address: meta.engineAddress ?? meta.positionManager, abi: ENGINE, functionName: 'deposit', args: [quoteIs0 ? review.amountAtomic : 0n, quoteIs0 ? 0n : review.amountAtomic, review.minShares] })
      setStep('sending'); jobStore.set(id, { phase: 'sending' })
      await settle('deposit', hash, meta, id)
    } catch (e) { fail(e, id) }
  }
  async function reviewWithdraw() {
    setProblem(null); setResult(null)
    if (!ready() || !meta || !canWithdraw) return
    setStep('quote')
    try {
      const fresh = await fetchPosition()
      const burn = ((fresh?.shares != null ? BigInt(fresh.shares) : 0n) * BigInt(pct)) / 100n
      if (burn <= 0n) throw new Error('too small')
      const { pub } = await clients(meta)
      const sim = await pub.simulateContract({ address: meta.engineAddress ?? meta.positionManager, abi: ENGINE, functionName: 'withdraw', account: address as Hex, args: [burn, address as Hex, 0n, 0n] })
      const legs = sim.result as readonly [bigint, bigint, bigint]
      const q = quoteIs0 ? legs[1] : legs[2], p = quoteIs0 ? legs[2] : legs[1]
      setReview({ kind: 'withdraw', sharesToBurn: burn, estQuote: q, estPaired: p, minQuote: applyToleranceBps(q, SLIPPAGE_TOLERANCE_BPS), minPaired: applyToleranceBps(p, SLIPPAGE_TOLERANCE_BPS) })
      setStep('review')
    } catch (e) { fail(await explain(e)) }
  }
  async function confirmWithdraw() {
    if (!meta || review?.kind !== 'withdraw') return
    const id = jobStore.start({ kind: 'out', label: pct === 100 ? 'everything' : `${pct}%`, market: name, href, phase: 'wallet' }); setJobId(id)
    try {
      const { eth, signer, pub } = await clients(meta)
      setStep('wallet'); await ensureChain(eth, meta)
      const request = { address: meta.engineAddress ?? meta.positionManager, abi: ENGINE, functionName: 'withdraw', account: address as Hex, args: [review.sharesToBurn, address as Hex, quoteIs0 ? review.minQuote : review.minPaired, quoteIs0 ? review.minPaired : review.minQuote] } as const
      const gas = engineWithdrawGas(await pub.estimateContractGas(request))
      const hash = await signer.writeContract({ ...request, gas })
      setStep('sending'); jobStore.set(id, { phase: 'sending' })
      await settle('withdraw', hash, meta, id, review.sharesToBurn)
    } catch (e) { fail(e, id) }
  }
  /** Look again for a move that was sent but not seen in time. Never sends anything. */
  async function checkAgain() {
    if (!pending || !meta) return
    setStep('sending'); jobStore.set(jobId, { phase: 'sending' })
    try { await settle(pending.kind, pending.txHash, meta, jobId, pending.asked) } catch (e) { fail(e, jobId) }
  }
  async function retryRecord() { if (pending && meta) await record(pending.kind, pending.txHash, meta) }
  async function getTestDollars() {
    if (!ready() || !meta?.usdg || !testMoney?.mint) return
    setProblem(null); setStep('minting')
    try {
      const { eth, signer, pub } = await clients(meta)
      await ensureChain(eth, meta)
      const thousand = parseUnits('1000', quoteDecimals)
      let h: Hex
      if (testMoney.faucet) {
        // The faucet has a wait between uses, so ask first: a refusal here costs no network fee.
        const ask = { address: testMoney.faucet, abi: FAUCET, functionName: 'mint', args: [meta.usdg, address as Hex, thousand] } as const
        await pub.simulateContract({ ...ask, account: address as Hex })
        h = await signer.writeContract(ask)
      } else h = await signer.writeContract({ address: meta.usdg, abi: ERC20, functionName: 'mint', args: [address as Hex, thousand] })
      const rc = await pub.waitForTransactionReceipt({ hash: h })
      if (rc.status !== 'success') throw new RevertedError()
      await fetchWallet(); setStep('idle')
    } catch (e) { fail(e) }
  }
  function reset() { setStep('idle'); setReview(null); setProblem(null); setResult(null) }
  const fmt = (a: bigint) => Number(formatUnits(a, quoteDecimals)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  /** A real but tiny amount must never read as zero. */
  const fmtPaired = (a: bigint) => {
    const n = Number(formatUnits(a, meta?.pairedDecimals ?? 18))
    return a > 0n && n < 0.000001 ? 'less than 0.000001' : n.toLocaleString('en-US', { maximumFractionDigits: 6 })
  }
  /** What a number of shares is worth at today's value, or null when the value can't be read. */
  const worthOf = (burn: bigint) => pos?.positionValueAtomic != null && shares > 0n ? (BigInt(pos.positionValueAtomic) * burn) / shares : null

  return {
    address, isConnected, connect, meta, metaState, live, pos, posState, amount, setAmount, pct, setPct, step, review, pending, problem, result, wallet,
    base, quote, name, href, chainId, explorer, testMoney, lending, lends, quoteDecimals, hasPos, shares, canDeposit, canWithdraw, busy,
    loadMeta, fetchPosition, reviewDeposit, confirmDeposit, reviewWithdraw, confirmWithdraw, checkAgain, retryRecord, getTestDollars, reset, fmt, fmtPaired, worthOf,
  }
}
export type MarketState = ReturnType<typeof useMarket>
