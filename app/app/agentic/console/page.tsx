import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { localReviewSession } from '@/lib/agentic/local-review/session'
import { loadConsole } from '@/lib/agentic/console/load'
import { ConsoleView } from './view'
export const dynamic = 'force-dynamic'
export default async function ConsolePage({ searchParams }: { searchParams: Promise<{ area?: string; runs?: string }> }) {
  const host = (await headers()).get('host')
  if (process.env.AGENTIC_CONSOLE_ENABLED !== 'true' || !await localReviewSession(host)) notFound()
  const params = await searchParams
  return <ConsoleView data={await loadConsole(host!)} area={params.area ?? 'inbox'} runs={params.runs} />
}
