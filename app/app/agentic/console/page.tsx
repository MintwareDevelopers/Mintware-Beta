import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { localReviewSession } from '@/lib/agentic/local-review/session'
import { hostedConsoleAccess } from '@/lib/agentic/console/access'
import { loadHostedConsole } from '@/lib/agentic/console/hosted'
import { ConsoleView } from './view'
import { ConsoleSignIn } from './sign-in'
export const dynamic = 'force-dynamic'
export default async function ConsolePage({ searchParams }: { searchParams: Promise<{ area?: string; runs?: string }> }) {
  const host = (await headers()).get('host')
  if (process.env.AGENTIC_CONSOLE_ENABLED !== 'true') notFound()
  const local = await localReviewSession(host)
  const access = local ? null : await hostedConsoleAccess()
  if (access && !access.session) {
    if (access.denied === 'off') notFound()
    return <ConsoleSignIn denied={access.denied} />
  }
  const hosted = access?.session
  const params = await searchParams
  // Mintware OS is the operator home now; the detailed console views stay reachable with ?area=.
  if (!local && !params.area) redirect('/app/os')
  if (params.area === 'review') return (await import('./review/page')).default()
  const data = local ? await (await import('@/lib/agentic/console/load')).loadConsole(host!) : await loadHostedConsole({ userId: hosted!.userId, wallets: hosted!.walletAddresses ?? [], admin: true })
  return <ConsoleView data={data} area={params.area ?? 'inbox'} runs={params.runs} />
}
