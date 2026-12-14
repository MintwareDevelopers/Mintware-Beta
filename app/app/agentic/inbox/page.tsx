import { cycleAmounts, displayInboxTitle } from '@/lib/agentic/amount-display'
import { TokenAmounts } from '../_components/TokenAmounts'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { isLocalHost } from '@/lib/agentic/local-review/session'
import { supervisorStore } from '@/lib/agentic/supervisor/store'
import { project } from '@/lib/agentic/supervisor/inbox'
import { measures } from '@/lib/agentic/supervisor/measures'
export const dynamic = 'force-dynamic'
async function readInbox() {
  const events = await supervisorStore().entries()
  return { events, now: Date.now() }
}
export default async function InboxPage() {
  if (
    process.env.NODE_ENV !== 'development' ||
    process.env.AGENTIC_LOCAL_REVIEW !== 'true' ||
    !isLocalHost((await headers()).get('host'))
  )
    notFound()
  const { events, now } = await readInbox()
  const items = project(events, now)
  const amountsFor = (scope: string) =>
    events
      .filter((e) => e.kind === 'supervisor_skill' && e.entry === scope)
      .reverse()
      .map((e) => cycleAmounts(e.evidence))
      .find((rows) => rows.length) ?? []
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-8">
      <h1 className="text-3xl font-semibold">Operations inbox</h1>
      <p>
        Local review · No signing or outbound notifications · Acknowledgment keeps active blockers
        open.
      </p>
      <header>
        <h2>Measured from the supervisor journal</h2>
        <pre className="overflow-auto text-sm">
          {JSON.stringify(measures(events, now), null, 2)}
        </pre>
        <p>
          Response time starts at first supervisor detection. Missing observations display null.
        </p>
      </header>
      {!items.length && <p>Run scripts/agentic-supervisor.ts --once to populate the inbox.</p>}
      {items.map((item) => (
        <article key={item.id} className="space-y-2 rounded-xl border p-5">
          <h2 className="text-xl">{displayInboxTitle(item.title)}</h2>
          {displayInboxTitle(item.title) !== item.title && (
            <small className="block text-slate-500">Raw: {item.title}</small>
          )}
          <p>
            {item.type} · {item.audience} → {item.recipient} · {item.state}
            {item.blocking ? ' · blocking' : ''}
          </p>
          <TokenAmounts rows={amountsFor(item.scope)} />
          <p>
            First detected {new Date(item.createdAt).toISOString()} · Updated{' '}
            {new Date(item.updatedAt).toISOString()}
          </p>
          {item.expiresAt && <p>Expires {new Date(item.expiresAt).toISOString()}</p>}
          {item.evidence.map((link) => (
            <p key={link}>
              {link.startsWith('/') || link.startsWith('https://') ? (
                <a className="underline" href={link}>
                  {link}
                </a>
              ) : (
                <code>{link}</code>
              )}
            </p>
          ))}
          <details>
            <summary>Recorded cycle evidence</summary>
            <pre className="overflow-auto text-sm">
              {JSON.stringify(
                events
                  .filter((e) => e.kind === 'supervisor_skill' && e.entry === item.scope)
                  .slice(-4),
                null,
                2,
              )}
            </pre>
          </details>
          {item.transaction !== undefined && (
            <details>
              <summary>Unsigned transaction</summary>
              <pre className="overflow-auto text-sm">
                {JSON.stringify(item.transaction, null, 2)}
              </pre>
            </details>
          )}
          {['open', 'acknowledged'].includes(item.state) && (
            <p className="break-all text-sm">
              Acknowledge locally:{' '}
              <code>
                node node_modules/tsx/dist/cli.mjs scripts/agentic-supervisor.ts --ack {item.id}
              </code>
            </p>
          )}
        </article>
      ))}
    </main>
  )
}
