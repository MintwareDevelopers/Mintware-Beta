import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { localReviewSession } from '@/lib/agentic/local-review/session'
import { hostedConsoleSession } from '@/lib/agentic/console/access'
import { loadHostedConsole } from '@/lib/agentic/console/hosted'
import { ConsoleView } from './view'
export const dynamic = 'force-dynamic'
export default async function ConsolePage({ searchParams }: { searchParams: Promise<{ area?: string; runs?: string }> }) {
  const host = (await headers()).get('host')
  if (process.env.AGENTIC_CONSOLE_ENABLED !== 'true') notFound()
  const local = await localReviewSession(host)
  const hosted = local ? null : await hostedConsoleSession()
  if (!local && !hosted) notFound()
  const params = await searchParams
  if (params.area === 'review') return (await import('./review/page')).default()
  const data = local ? await (await import('@/lib/agentic/console/load')).loadConsole(host!) : await loadHostedConsole({ userId: hosted!.userId, wallets: hosted!.walletAddresses ?? [], admin: true })
  return <ConsoleView data={data} area={params.area ?? 'inbox'} runs={params.runs} />
}
