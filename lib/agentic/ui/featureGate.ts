import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { localReviewSession } from '@/lib/agentic/local-review/session'

/** Per-feature page gate. The shared AGENTIC_UI_ENABLED flag alone must never publish a page. */
export async function requireFeature(flag: 'AGENTIC_JOURNEY_ENABLED' | 'AGENTIC_LAUNCH_ENABLED' | 'AGENTIC_MONITOR_ENABLED' | 'AGENTIC_DOSSIER_ENABLED') {
  if (process.env[flag] !== 'true' && !await localReviewSession((await headers()).get('host'))) notFound()
}
