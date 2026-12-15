import { notFound } from 'next/navigation'
import { hostedConsoleSession } from '@/lib/agentic/console/access'
import { readActions } from '@/lib/agentic/console/actions'
import { SupabaseOpsStore } from '@/lib/agentic/ops/supabase-store'
export const dynamic = 'force-dynamic'
export default async function ReviewPage() {
  if (!await hostedConsoleSession()) notFound()
  const actions = await readActions(new SupabaseOpsStore())
  return <main className="mx-auto max-w-3xl space-y-6 p-8">
    <a href="/app/agentic/console">Operator console</a>
    <h1 className="text-3xl font-semibold">Review prepared actions</h1>
    <p>Review one action at a time. Your wallet signs and sends. The agent verifies the receipt on its next run.</p>
    {!actions.length && <p>No prepared actions in the available hosted journal.</p>}
    {actions.map(a => <article key={a.id} className="rounded-xl border p-5">
      <h2 className="text-xl font-semibold">{a.title}</h2>
      <p>{a.manual ? 'Manual step · never signable' : a.state} · {a.entry}</p>
      <a className="underline" href={`/app/agentic/console/review/${a.id}`}>Review action</a>
    </article>)}
  </main>
}
