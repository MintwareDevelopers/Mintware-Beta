import { z } from 'zod'
import { reviewJourney } from '@/lib/agentic/journey/tasks'
import { authenticateAssetActor } from '@/lib/agentic/access'
export const runtime = 'nodejs'
const Body = z.object({ tenantId:z.string().uuid(), operation:z.enum(['read','approve','confirm']), expectedRevision:z.number().int().positive().optional(), planDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(), hash:z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional() }).strict()
const limits = new Map<string,{ until:number; count:number }>()
const reply = (body: unknown, status = 200) => Response.json(body,{ status,headers:{ 'Cache-Control':'private, no-store' } })
export async function POST(request: Request, context: { params: Promise<{ taskId:string }> }) {
  if (process.env.AGENTIC_JOURNEY_ENABLED !== 'true') return reply({ error:'Not enabled' },404)
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error:'Origin rejected' },403)
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  const wallet = request.headers.get('x-wallet-address') ?? ''
  if (!token || token.length > 8192) return reply({ error:'Authentication required' },401)
  try {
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
    const { taskId }=await context.params
    z.string().uuid().parse(taskId)
    if(body.operation==='approve' && (!body.expectedRevision || !body.planDigest))return reply({error:'Approval binding required'},400)
    if(body.operation==='confirm'&&!body.hash)return reply({error:'Transaction hash required'},400)
    const result=await reviewJourney({accessToken:token,wallet},{tenantId:body.tenantId,taskId},body.operation==='approve'?{kind:'approve',expectedRevision:body.expectedRevision!,planDigest:body.planDigest!}:body.operation==='confirm'?{kind:'confirm',hash:body.hash! as `0x${string}`}:{kind:'read'})
    return reply(result)
  } catch { return reply({ error:'Journey operation denied or invalid' },403) }
}
