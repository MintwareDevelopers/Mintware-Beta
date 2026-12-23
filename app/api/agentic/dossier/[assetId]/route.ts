import { boundedJson } from '@/lib/agentic/issuer/http'
import { issuerEnabled, issuerIdentity } from '@/lib/agentic/issuer/access'
import { issuerRepository } from '@/lib/agentic/issuer/repository'
import { contextForAsset } from '@/lib/agentic/facts/review'
import { z } from 'zod'
import { createAssetRepository } from '@/lib/agentic/assetRepository'
import { authenticateAssetActor } from '@/lib/agentic/access'
import { reviewFactBundle } from '@/lib/agentic/facts/extract'
export const runtime = 'nodejs'
const Body = z.object({ tenantId:z.string().uuid(), version:z.number().int().positive().max(2147483647), operation:z.enum(['read','review','publish']) }).strict()
const limits = new Map<string,{ until:number; count:number }>()
const reply = (body: unknown, status = 200) => Response.json(body,{ status,headers:{ 'Cache-Control':'private, no-store' } })
export async function POST(request: Request, context: { params: Promise<{ assetId:string }> }) {
  if (process.env.AGENTIC_DOSSIER_ENABLED !== 'true') return reply({ error:'Not enabled' },404)
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error:'Origin rejected' },process.env.AGENTIC_STORE === 'supabase' ? 404 : 403)
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  const wallet = request.headers.get('x-wallet-address') ?? ''
  if (!token || token.length > 8192) return reply({ error:'Authentication required' },process.env.AGENTIC_STORE === 'supabase' ? 404 : 401)
  try {
    if (process.env.AGENTIC_STORE === 'supabase') {
      if (!issuerEnabled()) return reply({ error: 'Not found' }, 404)
      const identity = await issuerIdentity(request)
      if (!identity) return reply({ error: 'Not found' }, 404)
      const body = Body.parse(await boundedJson(request, 2048))
      const assetId = (await context.params).assetId
      const record = await issuerRepository(identity).execute({ tenantId: body.tenantId, assetId }, { action: 'read' })
      if (!record?.dossier || record.dossier.version !== body.version) return reply({ error: 'Not found' }, 404)
      // Issuers see their own draft. Operators act on the reviewed store, where SQL requires a reviewer grant for
      // this org, a reviewer who didn't author the draft, a stated token type and current evidence; the same
      // reviewer publishes. Intake approval is required first. Publishing still admits no market and signs nothing.
      if (!identity.admin) return body.operation === 'read' ? reply({ asset: record.dossier, factDiagnostics: null }) : reply({ error: 'Not found' }, 404)
      if (body.operation !== 'read' && record.status !== 'approved') return reply({ error: 'Approve the intake first' }, 409)
      if (!identity.wallets.includes(wallet.toLowerCase())) return reply({ error: 'Not found' }, 404)
      const asset = await createAssetRepository()[body.operation]({ accessToken: token, wallet }, { tenantId: body.tenantId, assetId, version: body.version })
      return asset ? reply({ asset, factDiagnostics: null }) : reply({ error: 'Not found' }, 404)
    }
    const actor = await authenticateAssetActor(token,wallet)
    const now=Date.now()
    for (const [key,value] of limits) if (value.until<=now) limits.delete(key)
    const entry=limits.get(actor) ?? { until:now+60_000,count:0 }
    if (entry.count>=30 || (!limits.has(actor) && limits.size>=1000)) return reply({ error:'Rate limited' },429)
    entry.count++; limits.set(actor,entry)
    const reader=request.body?.getReader(); if (!reader) return reply({ error:'Body required' },400)
    const chunks:Uint8Array[]=[]; let size=0
    try { for (;;) { const part=await reader.read(); if(part.done)break; size+=part.value.length; if(size>2048)return reply({ error:'Body too large' },413);chunks.push(part.value) } }
    finally { await reader.cancel() }
    const body=Body.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    const { assetId }=await context.params
    const repo=createAssetRepository()
    const asset=await repo[body.operation]({ accessToken:token,wallet },{ tenantId:body.tenantId,assetId,version:body.version })
    return asset ? reply({ asset, factDiagnostics: asset.typedFacts ? reviewFactBundle(asset.typedFacts, contextForAsset(asset)) : null }) : reply({ error:'Dossier unavailable' },404)
  } catch { return reply({ error:'Dossier operation denied or invalid' },process.env.AGENTIC_STORE === 'supabase' ? 404 : 403) }
}
