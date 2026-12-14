import { localReviewSession } from '@/lib/agentic/local-review/session'
import { DecisionInputSchema } from '@/lib/agentic/facts/review'
import { z } from 'zod/v4'
import { createFactRepository } from '@/lib/agentic/facts/repository'
import { authenticateAssetActor } from '@/lib/agentic/access'
export const runtime = 'nodejs'
const Body = z.object({ tenantId:z.string().uuid(), version:z.number().int().positive().max(2147483647), operation:z.enum(['queue','decide']), decision: DecisionInputSchema.optional() }).strict()
const limits = new Map<string,{ until:number; count:number }>()
const reply = (body: unknown, status = 200) => Response.json(body,{ status,headers:{ 'Cache-Control':'private, no-store' } })
export async function POST(request: Request, context: { params: Promise<{ assetId:string }> }) {
  if (process.env.AGENTIC_DOSSIER_ENABLED !== 'true') return reply({ error:'Not enabled' },404)
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error:'Origin rejected' },403)
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  const wallet = request.headers.get('x-wallet-address') ?? ''
  const requestHost = request.headers.get('host') ?? ''
  const local = requestHost === new URL(request.url).host && await localReviewSession(requestHost)
  if (!local && (!token || token.length > 8192)) return reply({ error:'Authentication required' },401)
  try {
    const actor = await authenticateAssetActor(token ?? '',wallet,...(local ? [requestHost] : []))
    const now=Date.now()
    for (const [key,value] of limits) if (value.until<=now) limits.delete(key)
    const entry=limits.get(actor) ?? { until:now+60_000,count:0 }
    if (entry.count>=30 || (!limits.has(actor) && limits.size>=1000)) return reply({ error:'Rate limited' },429)
    entry.count++; limits.set(actor,entry)
    const reader=request.body?.getReader(); if (!reader) return reply({ error:'Body required' },400)
    const chunks:Uint8Array[]=[]; let size=0
    try { for (;;) { const part=await reader.read(); if(part.done)break; size+=part.value.length; if(size>8192)return reply({ error:'Body too large' },413);chunks.push(part.value) } }
    finally { await reader.cancel() }
    const body=Body.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    const { assetId }=await context.params
    const repo=createFactRepository()
    const scope={ tenantId:body.tenantId,assetId,version:body.version }, credentials={ accessToken:token ?? '',wallet,...(local ? { requestHost } : {}) }
    if ((body.operation === 'decide') !== !!body.decision) throw Error('invalid_operation')
    return reply(body.operation === 'queue' ? await repo.queue(credentials,scope) : await repo.decide(credentials,scope,body.decision))
  } catch { return reply({ error:'Review access denied' },403) }
}
