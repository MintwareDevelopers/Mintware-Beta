'use client'
import { useEffect, useRef, useState } from 'react'
import { useAccount, usePublicClient, useSendTransaction, useSwitchChain } from 'wagmi'
import { useMintwarePrivy } from '@/components/web2/providers'
import { checkIssuerAsset, issuerDeployment, issuerDeploymentData, validAddress, type AssetReport, type IssuerAdmission } from '@/lib/agentic/issuer/setup'
import type { Hex } from 'viem'

type Draft = { token: string; noticeHours: string; feeSink: string; hash?: Hex; wrapper?: string; stage: 1 | 2 | 3 }
const blank: Draft = {token:'', noticeHours:'48', feeSink:'', stage:1}
export function IssuerWrap({ admissions }: { admissions: IssuerAdmission[] }) {
  const privy = useMintwarePrivy()
  const {address, chainId} = useAccount()
  const client = usePublicClient({chainId:84532})
  const {sendTransactionAsync} = useSendTransaction()
  const {switchChainAsync} = useSwitchChain()
  const [draft, setDraft] = useState<Draft>(blank)
  const [report, setReport] = useState<AssetReport>()
  const [reviewed, setReviewed] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadedKey, setLoadedKey] = useState('')
  const lock = useRef(false)
  const key = privy.authenticated && address ? `mintware:issuer-wrap:v1:84532:${address.toLowerCase()}` : ''
  const currentKey = useRef(key); currentKey.current = key
  useEffect(() => {
    setReport(undefined); setReviewed(false); setMessage('')
    let next = {...blank, feeSink:address ?? ''}
    try {
      const saved = key ? JSON.parse(localStorage.getItem(key) ?? 'null') : null
      if (saved && typeof saved.token === 'string' && typeof saved.noticeHours === 'string' && typeof saved.feeSink === 'string') {
        // Never restore checks or approval. A submitted hash is recovered before allowing another deployment.
        next = {...next, token:saved.token, noticeHours:saved.noticeHours, feeSink:saved.feeSink,
          stage:1, hash:/^0x[0-9a-fA-F]{64}$/.test(saved.hash) ? saved.hash : undefined}
      }
    } catch { /* Storage is optional; checks are always rerun. */ }
    setDraft(next); setLoadedKey(key)
  }, [key, address])
  const save = (next: Draft) => {
    setDraft(next)
    try { if (key) localStorage.setItem(key, JSON.stringify(next)) }
    catch { setMessage('Browser storage is unavailable. Save the transaction hash before leaving.') }
  }
  const admission = admissions.find(a => a.underlying.toLowerCase() === draft.token.toLowerCase())
  const run = async (action: 'check' | 'deploy' | 'receipt') => {
    if (lock.current || !privy.ready || !privy.authenticated || !address || !client || loadedKey !== key) return
    lock.current = true; setBusy(true); setMessage('Checking…')
    const startedKey = key
    try {
      if (chainId !== 84532) throw Error('Switch to Base Sepolia testnet first.')
      if (action === 'receipt') {
        if (!draft.hash) throw Error('No deployment transaction recorded.')
        const [tx, receipt] = await Promise.all([client.getTransaction({hash:draft.hash}), client.waitForTransactionReceipt({hash:draft.hash})])
        if (currentKey.current !== startedKey) return
        if (tx.from.toLowerCase() !== address.toLowerCase() || tx.to !== null) throw Error('This is not a deployment by this issuer.')
        if (!admission || tx.input.toLowerCase() !== issuerDeploymentData(admission, address, draft).data.toLowerCase()) throw Error('Transaction does not match this draft and the reviewed wrapper constructor.')
        if (receipt.status !== 'success') { save({...draft, hash:undefined, stage:1}); throw Error('Deployment reverted. Recheck the asset before retrying.') }
        if (!receipt.contractAddress) throw Error('Deployment address unavailable.')
        save({...draft, wrapper:receipt.contractAddress, stage:3}); setMessage('Deployment confirmed. Operator registration is still required.'); return
      }
      if (!validAddress(draft.token)) throw Error('Enter a valid nonzero underlying token address.')
      const fresh = await checkIssuerAsset(client, draft.token, address, admission)
      if (currentKey.current !== startedKey) return
      setReport(fresh)
      if (!fresh.passed || !admission) { setReviewed(false); save({...draft, stage:1}); throw Error('Asset refused. Resolve the failed checks before continuing.') }
      if (action === 'check') { save({...draft, stage:2}); setMessage('Asset checks passed. Review the issuer terms.'); return }
      if (!reviewed || draft.hash) throw Error('Review the terms before signing. Recover any existing transaction first.')
      const deployment = issuerDeployment(admission, fresh, address, draft)
      const tx = {account:address, chainId:84532, data:deployment.data}
      await client.estimateGas(tx)
      if (currentKey.current !== startedKey) return
      setMessage('Confirm the prepared deployment in your own wallet.')
      const hash = await sendTransactionAsync(tx)
      // Persist immediately, even if the wallet changes while its signature dialog is open.
      const submitted = {...draft, hash, stage:3 as const}
      try { localStorage.setItem(startedKey, JSON.stringify(submitted)) } catch { /* Hash remains visible below. */ }
      if (currentKey.current !== startedKey) return
      save(submitted); setMessage(`Transaction submitted: ${hash}. Check confirmation below.`)
      const receipt = await client.waitForTransactionReceipt({hash})
      if (currentKey.current !== startedKey) return
      if (receipt.status !== 'success') { save({...submitted, hash:undefined, stage:1}); throw Error('Deployment reverted. Recheck the asset before retrying.') }
      if (!receipt.contractAddress) throw Error('Deployment address unavailable. Recover confirmation below.')
      save({...submitted, wrapper:receipt.contractAddress}); setMessage('Deployment confirmed. Operator registration is still required.')
    } catch (error) { if (currentKey.current === startedKey) setMessage(error instanceof Error ? error.message.slice(0, 500) : 'Operation failed. Try again.') }
    finally { lock.current = false; setBusy(false) }
  }
  if (!privy.ready) return <p role="status">Loading your session…</p>
  if (!privy.authenticated || !address) return <div><p>Sign in and connect the issuer wallet to begin.</p><button className="mw-btn" disabled={!privy.enabled} onClick={() => privy.authenticated ? privy.connectWallet() : privy.login()}>Sign in with issuer wallet</button></div>
  if (loadedKey !== key) return <p role="status">Loading this issuer’s draft…</p>
  const disabled = busy || chainId !== 84532 || loadedKey !== key
  return <div className="space-y-6">
    <p className="break-all">Issuer wallet: {address}</p>
    {chainId !== 84532 ? <button className="mw-btn" onClick={() => void switchChainAsync({chainId:84532}).catch(() => setMessage('Network switch was not completed.'))}>Switch to Base Sepolia testnet</button> : null}
    <ol className="flex flex-wrap gap-5" aria-label="Setup progress">{['Asset check','Terms','Deploy'].map((label,i) => <li key={label} aria-current={draft.stage === i+1 ? 'step' : undefined}>{i+1}. {label}</li>)}</ol>
    <p role="status" aria-live="polite">{message}</p>
    <fieldset disabled={disabled || !!draft.hash} className="space-y-4 rounded-[24px] mw-raise-sm p-5">
      <legend className="text-xl font-semibold">1. Asset check</legend>
      <label className="block">Underlying token address<input className="mt-2 block w-full rounded-lg border p-3" value={draft.token} onChange={e => {save({...draft, token:e.target.value.trim(), stage:1}); setReport(undefined); setReviewed(false)}} /></label>
      <p>Only tokens with operator-reviewed Template C evidence and pinned, non-upgradeable code are supported. Unknown admin powers are refused.</p>
      <button className="mw-btn" onClick={() => void run('check')}>Check asset</button>
      {report ? <ul className="space-y-2">{report.checks.map(check => <li key={check.id}>{check.pass ? 'Pass' : 'Fail'} — {check.message}</li>)}<li>Observed at block {report.block}.</li></ul> : null}
    </fieldset>
    {draft.stage >= 2 && report?.passed ? <fieldset disabled={disabled || !!draft.hash} className="space-y-4 rounded-[24px] mw-raise-sm p-5">
      <legend className="text-xl font-semibold">2. Terms</legend>
      <p>Redemption mode: asynchronous. Holders request redemption, wait for issuer fulfilment, then claim. Underlying eligibility, pause and freeze controls can block exits.</p>
      <label className="block">Notice period (whole hours)<input className="mt-2 block w-full rounded-lg border p-3" inputMode="numeric" value={draft.noticeHours} onChange={e => {save({...draft, noticeHours:e.target.value, stage:2}); setReviewed(false)}} /></label>
      <label className="block">Fee sink / surplus treasury<input className="mt-2 block w-full rounded-lg border p-3" value={draft.feeSink} onChange={e => {save({...draft, feeSink:e.target.value.trim(), stage:2}); setReviewed(false)}} /></label>
      <p>Holder summary: {draft.noticeHours} hours notice is issuer policy, not a contract-enforced delay or settlement guarantee. Healthy backing is 1:1; shortfalls pay pro rata. Only admitted operators can mint.</p>
      {admission?.disclosures.map(text => <p className="text-sm" key={text}>{text}</p>)}
      <label className="flex gap-3"><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />I reviewed the terms and will keep wrapper custody eligible and provide a forced-redemption path.</label>
      <button className="mw-btn" disabled={!reviewed} onClick={() => {try {issuerDeployment(admission!, report, address, draft); save({...draft, stage:3})} catch(e) {setMessage((e as Error).message)}}}>Review deployment</button>
    </fieldset> : null}
    {draft.stage === 3 && !draft.hash ? <section className="space-y-3 rounded-[24px] mw-raise-sm p-5"><h2 className="text-xl font-semibold">3. Deploy</h2><p>Base Sepolia · async wrapper · issuer {address} · fee sink {draft.feeSink} · {draft.noticeHours} hours policy notice. Your wallet pays testnet gas.</p><button className="mw-btn" disabled={disabled || !reviewed || !report?.passed} onClick={() => void run('deploy')}>Sign deployment in my wallet</button></section> : null}
    {draft.hash ? <section className="space-y-3 break-all"><h2 className="text-xl font-semibold">Deployment record</h2><p>Transaction: {draft.hash}</p><p>Underlying: {draft.token}</p><p>Notice: {draft.noticeHours} hours (issuer policy). Fee sink: {draft.feeSink}.</p>{draft.wrapper ? <><p>New wrapper: {draft.wrapper}</p><ol className="list-inside list-decimal space-y-2"><li>Issuer: authorize the new wrapper for underlying custody.</li><li>Issuer: propose mint operators, wait the separate 48-hour admission timelock, then confirm them.</li><li>Operator: register the wrapper and reviewed notice policy for monitoring in the console. Deployment does not register it automatically.</li><li>Operator: verify the wrapper appears in the console and the monitor, redemption and capital agents’ daily run.</li></ol></> : <button className="mw-btn" disabled={disabled} onClick={() => void run('receipt')}>Check deployment confirmation</button>}</section> : null}
  </div>
}
