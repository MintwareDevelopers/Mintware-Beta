import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { isLocalHost } from '@/lib/agentic/local-review/session'
import { capitalBundle, localCapitalView } from '@/lib/agentic/capital/service'
import { prepare } from '@/lib/agentic/journey/prepare'
import { fixtureComposer } from '@/lib/agentic/mcp/server'
import { createRuntime } from '@/lib/agentic/mcp/runtime'
import type { Address } from 'viem'
export const dynamic = 'force-dynamic'
/** Read-only entry to T10 preparation. The existing authenticated task journey still owns signing review. */
export default async function PreparePage({ searchParams }: { searchParams: Promise<{ address?: string; engine?: string; chainId?: string }> }) {
  if (process.env.NODE_ENV !== 'development' || process.env.AGENTIC_LOCAL_REVIEW !== 'true' || !isLocalHost((await headers()).get('host'))) notFound()
  const q = await searchParams
  if (!/^0x[0-9a-f]{40}$/i.test(q.address ?? '') || !/^0x[0-9a-f]{40}$/i.test(q.engine ?? '')) notFound()
  const chainId = Number(q.chainId)
  if (![84532, 46630].includes(chainId)) notFound()
  const view = await localCapitalView(q.address as Address, chainId)
  const position = view.snapshot.positions.find(p => p.address.toLowerCase() === q.engine!.toLowerCase())
  if (!position) notFound()
  const bundle = await capitalBundle(), asset = bundle?.assets.find(a => a.asset.assetId === position.dossier?.assetId && a.asset.version === position.dossier.version)?.asset
  let result: unknown = { ok: false, reason: 'No published dossier bound to this position; ask the operator to publish one before journey preparation.', transactions: [] }
  if (bundle && asset) {
    const runtime = createRuntime(bundle)
    try { result = await prepare({ asset, chainId, engine: q.engine as Address, wallet: q.address as Address, intent: { kind: 'withdraw', shares: position.shares, recipient: q.address as Address, slippageBps: 50 } }, fixtureComposer, await runtime.options(chainId)) }
    catch { result = { ok: false, reason: 'Verified journey data or monitoring unavailable.', transactions: [] } }
    finally { await runtime.close() }
  }
  return <main className="mx-auto max-w-4xl space-y-4 p-8"><h1>Testnet exit · Journey preparation</h1><p>This uses the existing journey preflight. Preparation is unsigned; no wallet is connected here.</p><pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(result, null, 2)}</pre><a href={`/app/agentic/capital?address=${q.address}`}>Back to capital</a></main>
}
