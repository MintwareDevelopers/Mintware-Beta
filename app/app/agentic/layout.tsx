import type { ReactNode } from 'react'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { localReviewSession } from '@/lib/agentic/local-review/session'

export const dynamic = 'force-dynamic'

/** Server-only gate shared by every agentic page; individual gates still apply. */
export default async function AgenticLayout({ children }: { children: ReactNode }) {
  if (process.env.AGENTIC_UI_ENABLED !== 'true'
    && !await localReviewSession((await headers()).get('host'))) notFound()
  return children
}
