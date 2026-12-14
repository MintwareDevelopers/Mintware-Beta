import { cycleAmounts } from '@/lib/agentic/amount-display'
import { TokenAmounts } from '../_components/TokenAmounts'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { cardStore } from '@/lib/agentic/cardops/cycle'
import { OpsStore } from '@/lib/agentic/ops/store'
import { isLocalHost } from '@/lib/agentic/local-review/session'
export const dynamic = 'force-dynamic'
async function readOperations() {
  const store = new OpsStore()
  const entries = (await store.entries()).filter(
    (e) => e.kind === 'cycle' || e.kind === 'cycle_error',
  )
  const tasks = await store.tasks()
  const cardEntries = await cardStore().entries()
  return { entries, tasks, cardEntries, observedAt: Date.now() }
}
export default async function OpsPage() {
  if (
    process.env.NODE_ENV !== 'development' ||
    process.env.AGENTIC_LOCAL_REVIEW !== 'true' ||
    !isLocalHost((await headers()).get('host'))
  )
    notFound()
  const { entries, tasks, cardEntries, observedAt } = await readOperations()
  const latest = [...new Map(entries.map((e) => [String(e.engine), e])).values()]
  const cards = [
    ...new Map(
      cardEntries
        .filter((e) => e.kind === 'cycle' || e.kind === 'cycle_error')
        .map((e) => [String(e.engine), e]),
    ).values(),
  ]
  const activeTasks = tasks.filter(
    (t) => t.task.state === 'awaiting_approval' && Date.parse(t.transaction.expiresAt) > observedAt,
  )
  return (
    <main className="mx-auto max-w-6xl space-y-8 p-8">
      <h1 className="text-3xl font-semibold">Capital operations</h1>
      <p>Local review · Unsigned owner / keeper transactions · No signing on this page</p>
      {!latest.length && (
        <p>No cycles recorded. Run scripts/agentic-ops.ts for an admitted engine.</p>
      )}
      {latest.map((entry) => (
        <section key={String(entry.engine)} className="space-y-4 rounded-xl border p-6">
          <h2 className="break-all text-xl">{String(entry.engine)}</h2>
          {entry.skill === 'appraisal' && <p>{String(entry.disclosure)}</p>}
          <TokenAmounts rows={cycleAmounts(entry)} />
          <h3>Auto / prepare / escalate and idle share</h3>
          <pre className="overflow-auto text-sm">{JSON.stringify(entry.measures, null, 2)}</pre>
          <h3>Latest decisions and simulation results</h3>
          <pre className="overflow-auto text-sm">
            {JSON.stringify({ decisions: entry.decisions, outcomes: entry.outcomes }, null, 2)}
          </pre>
          <h3>Escalations</h3>
          <pre className="overflow-auto text-sm">
            {JSON.stringify(entry.diagnosis ?? entry.error ?? null, null, 2)}
          </pre>
          <details>
            <summary>Latest pinned snapshot</summary>
            <pre className="overflow-auto text-sm">{JSON.stringify(entry.snapshot, null, 2)}</pre>
          </details>
          <h3>Owner / keeper transactions awaiting approval</h3>
          {activeTasks
            .filter((t) => {
              const [chain, engine] = String(entry.engine).split(':')
              const hook = (entry.snapshot as { hook?: string } | undefined)?.hook
              return (
                t.transaction.chainId === Number(chain) &&
                [engine, hook?.toLowerCase()].includes(t.transaction.to.toLowerCase())
              )
            })
            .map((t) => (
              <article key={t.id} className="rounded-xl border p-4">
                <p>{t.transaction.reason}</p>
                <p>
                  Task {t.id} · expires {t.transaction.expiresAt}
                </p>
                <pre className="overflow-auto text-sm">
                  {JSON.stringify(t.transaction, null, 2)}
                </pre>
              </article>
            ))}
        </section>
      ))}

      <section className="space-y-4">
        <h2 className="text-2xl font-semibold">Card and Earn operations</h2>
        <p>Local fork only · Fixture spend history · Earn liquidity monitoring</p>
        {!cards.length && (
          <p>
            No card cycles recorded. Run scripts/agentic-cardops.ts with a local gateway and vault.
          </p>
        )}
        {cards.map((entry) => (
          <article key={String(entry.engine)} className="rounded-xl border p-6 space-y-3">
            <h3 className="break-all">{String(entry.engine)}</h3>
            <TokenAmounts rows={cycleAmounts(entry)} />
            <h4>Latest decisions and escalations</h4>
            <pre className="overflow-auto text-sm">
              {JSON.stringify(
                {
                  decisions: entry.decisions,
                  outcomes: entry.outcomes,
                  escalations: entry.escalations,
                  error: entry.error,
                },
                null,
                2,
              )}
            </pre>
            <h4>Daily cap raw values and reset time (UTC epoch)</h4>
            <pre className="overflow-auto text-sm">{JSON.stringify(entry.caps, null, 2)}</pre>
            <details>
              <summary>Pinned balances before and after</summary>
              <pre className="overflow-auto text-sm">
                {JSON.stringify({ before: entry.snapshot, after: entry.after }, null, 2)}
              </pre>
            </details>
          </article>
        ))}
      </section>
    </main>
  )
}
