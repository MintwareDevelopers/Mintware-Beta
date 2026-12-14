import { timingSafeEqual } from 'node:crypto'
import { agenticChains } from '@/lib/agentic/chains'
import { runMonitor } from '@/lib/agentic/monitor/run'
export const runtime = 'nodejs'
export async function POST(request: Request) {
  if (process.env.AGENTIC_MONITOR_ENABLED !== 'true') return Response.json({ error: 'Not enabled' }, { status: 404 })
  const expected = process.env.CRON_SECRET, token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  if (!expected || !token || Buffer.byteLength(token) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const reports = []
    for (const chain of Object.values(agenticChains).filter(c => c.kind === 'testnet')) reports.push(await runMonitor(chain.chainId, true))
    return Response.json({ reports }, { headers: { 'Cache-Control': 'no-store' } })
  } catch { return Response.json({ error: 'Monitor unavailable; existing findings retained' }, { status: 503 }) }
}
