import { createHandler } from '@/lib/web2/routeHandler'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300

// Kept literal so the route module imports nothing from the agent layer at build time.
const RUN_FAILED = 'supervisor unavailable: run or hosted report failed'

export const GET = createHandler(async (_req, ctx) => {
  try {
    // Lazy import: Next.js imports every route while collecting page data, and Vercel's 8 GB build
    // container ran out of memory when this pulled the whole supervisor graph in at module load.
    const { serverlessRun } = await import('@/lib/agentic/supervisor/serverless')
    const result = await serverlessRun()
    if (!result.ran) return ctx.json(result)
    // Exactly the T47 allowlist; no report objects or exception text cross this boundary.
    console.log(result.line)
    return ctx.json(JSON.parse(result.line))
  } catch {
    return ctx.json({ran: false, reason: RUN_FAILED}, 500)
  }
}, {auth: 'bearer-token', quiet: true})
