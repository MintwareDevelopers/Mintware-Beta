import { NextRequest, NextResponse } from 'next/server'
import { createHandler } from '@/lib/web2/routeHandler'
import { allowedQuestion, bodySchema, submitQuestion, unavailable } from '@/lib/agentic/questions/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Lazy factory: flag-off requests do not initialize Redis, read a body or open the DB.
let enabledHandler: ReturnType<typeof createHandler> | undefined
export async function POST(req: NextRequest) {
  if (process.env.AGENTIC_QUESTIONS_ENABLED !== 'true') return NextResponse.json({ error: 'Not found' }, { status: 404 })
  enabledHandler ??= createHandler(async (req, ctx) => {
    const refuse = () => ctx.json({ status: 'unavailable', message: unavailable }, 400)
    if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return refuse()
    const reader = req.body?.getReader()
    if (!reader) return refuse()
    const chunks: Uint8Array[] = []; let size = 0
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.length
        if (size > 2048) return refuse()
        chunks.push(part.value)
      }
    } finally { await reader.cancel() }
    let body: ReturnType<typeof bodySchema.parse>
    try { body = bodySchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
    catch { return refuse() }
    if (!allowedQuestion(body.question)) return refuse()
    try {
      const result = await submitQuestion(ctx.supabase, body.engine, body.question.trim())
      return ctx.json(result, result.status === 'unavailable' ? 400 : 200)
    } catch { return ctx.json({ status: 'unavailable', message: 'Questions are temporarily unavailable. Please try again later.' }, 503) }
  }, { auth: 'none', quiet: true, rateLimit: { max: 5, windowMs: 60_000, failClosed: true,
    prefix: 'mw_holder_questions', privateKey: true } })
  const response = await enabledHandler(req)
  response.headers.set('Cache-Control', 'no-store')
  return response
}
