import { createHandler } from '@/lib/web2/routeHandler'
import { RUN_FAILED, serverlessRun } from '@/lib/agentic/supervisor/serverless'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300

export const GET = createHandler(async (_req, ctx) => {
  try {
    const result = await serverlessRun()
    if (!result.ran) return ctx.json(result)
    // Exactly the T47 allowlist; no report objects or exception text cross this boundary.
    console.log(result.line)
    return ctx.json(JSON.parse(result.line))
  } catch {
    return ctx.json({ran: false, reason: RUN_FAILED}, 500)
  }
}, {auth: 'bearer-token', quiet: true})
