import { unstable_cache } from 'next/cache'
import { z } from 'zod'
import { getServiceClient } from '@/lib/web2/supabase'
import type { PublicAgentStatuses } from './public-status'

const rowSchema = z.object({
  engine: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(s => s.toLowerCase()),
  chain_id: z.number().int().positive(),
  checked_at: z.string().datetime({ offset: true }).nullable(),
  status: z.enum(['ok', 'price_within_limits', 'issue', 'paused']),
  issue_code: z.enum(['price_check_paused', 'appraisal_refresh', 'review_pending', 'depth_limited']).nullable(),
  open_escalations: z.number().int().nonnegative(),
  appraisal_age_secs: z.number().finite().nonnegative().nullable(),
})

const readCached = unstable_cache(async (): Promise<PublicAgentStatuses> => {
  // Recheck inside the cache loader as well as before cache access.
  if (process.env.AGENTIC_PUBLIC_STATUS_ENABLED !== 'true') return null
  try {
    const { data, error } = await getServiceClient().rpc('agentic_public_status')
    if (error) return null // Includes missing function/table during a dark rollout.
    const parsed = z.array(rowSchema).safeParse(data)
    // Explicit schema projection strips unexpected fields; never serialize raw RPC data/errors.
    return parsed.success ? { rows: parsed.data, fetchedAt: Date.now() } : null
  } catch {
    return null
  }
}, ['agentic-public-status-v1'], { revalidate: 60 })

export async function getPublicAgentStatuses(): Promise<PublicAgentStatuses> {
  if (typeof window !== 'undefined') throw Error('public_status_server_only')
  if (process.env.AGENTIC_PUBLIC_STATUS_ENABLED !== 'true') return null
  const result = await readCached()
  return result ? { ...result, fetchedAt: Date.now() } : null
}
