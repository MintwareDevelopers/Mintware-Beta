import { notFound } from 'next/navigation'
import { hostedConsoleAccess } from '@/lib/agentic/console/access'
import { readActions } from '@/lib/agentic/console/actions'
import { SupabaseOpsStore } from '@/lib/agentic/ops/supabase-store'
import { decodedAction, safeOutput } from '@/lib/agentic/console/action-model'
import { agenticChains } from '@/lib/agentic/chains'
import { privyWalletFor } from '@/lib/agentic/console/privy-signing'
import { SignAction } from '../sign-action'
import { ApproveAction } from '../approve-action'
import { ConsoleSignIn } from '../../sign-in'
export const dynamic = 'force-dynamic'
export default async function ActionPage({ params }: { params: Promise<{ id: string }> }) {
  const access = await hostedConsoleAccess()
  if (!access.session) {
    if (access.denied === 'off') notFound()
    return <ConsoleSignIn denied={access.denied} />
  }
  const { id } = await params
  const action = (await readActions(new SupabaseOpsStore())).find(a => a.id === id)
  if (!action) notFound()
  const p = action.transaction
  const decoded = p && !action.manual ? decodedAction(p) : null
  return <main className="mx-auto max-w-3xl space-y-6 p-8">
    <a className="underline" href="/app/agentic/console/review">All prepared actions</a>
    <h1 className="text-3xl font-semibold">{action.title}</h1>
    <p>{action.manual ? 'Manual step — complete the operator instructions; no wallet action is available.' : `Status: ${action.state}`}</p>
    {action.manual && <pre className="overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(action.manualDetails, null, 2)}</pre>}
    {p && <>
      <dl className="space-y-3 break-all">
        <dt>Function</dt><dd>{decoded?.functionName ?? 'Unsupported call'}</dd>
        {decoded?.arguments.map(arg => <div key={arg.name}><dt>{arg.name} ({arg.type})</dt><dd>{arg.value}</dd></div>)}
        <dt>Target</dt><dd>{action.label}: {p.to}</dd>
        <dt>Chain</dt><dd>{agenticChains[p.chainId]?.name ?? 'Unsupported'} ({p.chainId})</dd>
        <dt>Required wallet</dt><dd>{p.from}</dd>
        <dt>Native value</dt><dd>{p.value} wei</dd>
        <dt>Agent reason</dt><dd>{p.reason}</dd>
        <dt>Recorded simulation</dt><dd>{p.simulation.ok ? 'Succeeded' : 'Failed'} at block {p.simulation.block}</dd>
        <dt>Expires</dt><dd>{p.expiresAt}</dd>
      </dl>
      <details><summary>Raw calldata</summary><pre className="overflow-auto whitespace-pre-wrap break-all">{p.data}</pre></details>
      <details><summary>Safe-compatible unsigned output (Safe signing deferred)</summary><pre className="overflow-auto">{JSON.stringify(safeOutput(p), null, 2)}</pre></details>
    </>}
    <section><h2 className="text-xl font-semibold">Agent evidence</h2><ul>{action.evidence.map((e, i) => <li key={i} className="break-all">{e}</li>)}</ul></section>
    {action.txHash && <p className="break-all">Transaction: {action.txHash}. {action.failure}</p>}
    {!action.manual && action.state === 'pending' && (privyWalletFor(action) ? <ApproveAction id={action.id} expiresAt={action.transaction!.expiresAt} /> : <SignAction action={action} />)}
  </main>
}
