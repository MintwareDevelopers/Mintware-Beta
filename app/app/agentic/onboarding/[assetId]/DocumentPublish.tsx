'use client'
import { useEffect, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import type { AssetVersion } from '@/lib/agentic/domain'
import type { IssuerRecord } from '@/lib/agentic/issuer/model'

const INSTRUMENTS: Record<AssetVersion['instrument'], string> = {
  allocated_asset: 'A held asset', fund_share: 'A fund share', debt_claim: 'A loan or note',
  strategy_share: 'A strategy share', synthetic: 'A price tracker', unknown: 'Not stated',
}

/** Operators only, after intake approval: review, then publish, this issuer's latest documents. */
export function DocumentPublish({ tenantId, assetId, record, onChange }: { tenantId: string; assetId: string; record: IssuerRecord; onChange?: () => void }) {
  const { getAccessToken } = usePrivy()
  const { address } = useMintwareIdentity()
  const [asset, setAsset] = useState<AssetVersion | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const version = record.dossier?.version

  async function post(operation: 'read' | 'review' | 'publish') {
    const token = await getAccessToken()
    const response = await fetch(`/api/agentic/dossier/${encodeURIComponent(assetId)}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-wallet-address': address ?? '' },
      body: JSON.stringify({ tenantId, version, operation }) })
    const data = await response.json()
    if (!response.ok) throw Error(operation === 'read' ? 'Not readable with your access.'
      : 'Refused. You need a reviewer grant for this organization, you can’t review documents your own wallet uploaded, the token type must be stated, and the evidence must be under 30 days old. Publishing must be done by the same reviewer.')
    return data.asset as AssetVersion
  }
  useEffect(() => {
    if (!address || !version) return
    post('read').then(setAsset, () => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, version])

  async function act(operation: 'review' | 'publish') {
    setBusy(true); setMessage('')
    try { setAsset(await post(operation)); setConfirmed(false); setMessage(operation === 'review' ? 'Reviewed.' : 'Published.'); onChange?.() }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Refused.') }
    finally { setBusy(false) }
  }
  if (!version) return null
  const status = asset?.status
  return <section className="space-y-3 rounded border p-4">
    <h2 className="text-xl font-semibold">Publish the documents</h2>
    <p>Version {version} · {status ? status : 'status not readable with your access'} · Token type: {INSTRUMENTS[(asset ?? record.dossier!).instrument]}</p>
    {(asset ?? record.dossier!).instrument === 'unknown' && <p className="text-sm">The issuer didn’t say what the token is. Ask them to upload the document again with the token type selected.</p>}
    {status && status !== 'published' && <>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        I read the documents and answers, and the token type and evidence above are right.</label>
      <div className="flex gap-3">
        <button disabled={busy || !confirmed || status !== 'draft'} onClick={() => void act('review')} className="rounded border px-4 py-2 disabled:opacity-40">Review</button>
        <button disabled={busy || !confirmed || status !== 'reviewed'} onClick={() => void act('publish')} className="rounded border px-4 py-2 disabled:opacity-40">Publish</button>
      </div>
    </>}
    <p className="text-sm">Only a reviewer for this organization can do this, and not with the wallet that uploaded the documents. Publishing admits no market and signs nothing.</p>
    {message && <p role="status">{message}</p>}
  </section>
}
