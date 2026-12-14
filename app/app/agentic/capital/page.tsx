import { displayCapitalFact } from '@/lib/agentic/amount-display'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import type { Address } from 'viem'
import { isLocalHost } from '@/lib/agentic/local-review/session'
import { localCapitalView } from '@/lib/agentic/capital/service'
import { answer } from '@/lib/agentic/capital/answer'
export const dynamic = 'force-dynamic'
export default async function CapitalPage({
  searchParams,
}: {
  searchParams: Promise<{ address?: string; question?: string }>
}) {
  if (
    process.env.NODE_ENV !== 'development' ||
    process.env.AGENTIC_LOCAL_REVIEW !== 'true' ||
    !isLocalHost((await headers()).get('host'))
  )
    notFound()
  const params = await searchParams
  if (!params.address || !/^0x[0-9a-f]{40}$/i.test(params.address))
    return (
      <main className="p-8">
        <h1>Your capital · Testnet only</h1>
        <form>
          <label>
            Wallet address <input name="address" required pattern="0x[0-9a-fA-F]{40}" />
          </label>
          <button>View capital</button>
        </form>
      </main>
    )
  const view = await localCapitalView(params.address as Address)
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-8">
      <header>
        <p>Mintware · Testnet only · Local review</p>
        <h1 className="text-3xl font-semibold">Your capital</h1>
        <p className="break-all">{view.snapshot.wallet}</p>
        <p>
          Separate products, separate claims. Amounts show token units; raw values remain in the
          details. No signing here.
        </p>
      </header>
      {Object.entries(view.snapshot.blocks).map(([chain, b]) => (
        <p key={chain}>
          Chain {chain} · Block {b.number} · {new Date(b.timestamp * 1000).toISOString()}
        </p>
      ))}
      {view.snapshot.unavailable.map((u) => (
        <p role="alert" key={u.id}>
          {u.id}: {u.reason}
        </p>
      ))}
      {view.snapshot.excluded.map((e) => (
        <p key={e}>{e}</p>
      ))}
      {!view.snapshot.positions.length && <p>{view.facts.find((f) => f.id === 'empty')?.text}</p>}
      {view.facts.filter(f => f.id.startsWith('credit:')).map(f => (
        <article key={f.id} className="space-y-4 rounded-xl border p-6">
          <h2 className="text-xl font-semibold">Morpho credit</h2>
          <p className="break-words" data-fact-id={f.id}>{f.text}</p>
          <small>Source: {f.fields.join(', ')}</small>
          <p>Review credit warnings and unsigned recovery alternatives in the supervisor inbox.</p>
        </article>
      ))}
      {view.snapshot.positions.map((p) => (
        <article key={p.id} className="space-y-4 rounded-xl border p-6">
          <h2 className="text-xl font-semibold">{p.id}</h2>
          {(['what', 'doing', 'earns', 'exit', 'risk'] as const).map((category) => (
            <section key={category}>
              <h3 className="font-medium">
                {
                  {
                    what: 'What it is',
                    doing: 'Doing now',
                    earns: 'What it earns',
                    exit: 'Getting out',
                    risk: 'Risks',
                  }[category]
                }
              </h3>
              {view.facts
                .filter((f) => f.positionId === p.id && f.category === category)
                .map((f) => (
                  <p key={f.id} className="my-2 break-words" data-fact-id={f.id}>
                    {displayCapitalFact(f, p)}
                    {displayCapitalFact(f, p) !== f.text && (
                      <small className="block text-slate-500">Raw: {f.text}</small>
                    )}
                    <small className="block text-slate-500">Source: {f.fields.join(', ')}</small>
                  </p>
                ))}
            </section>
          ))}
          {p.prepareHref ? (
            <a className="inline-block rounded border px-4 py-2" href={p.prepareHref}>
              Exit: open journey preparation
            </a>
          ) : (
            <p>Journey preparation is not available for this product.</p>
          )}
          <details>
            <summary>Snapshot fields</summary>
            <pre className="overflow-auto text-xs">{JSON.stringify(p, null, 2)}</pre>
          </details>
        </article>
      ))}
      <form>
        <input type="hidden" name="address" value={params.address} />
        <label>
          Ask about your capital{' '}
          <input
            className="rounded border p-2"
            name="question"
            defaultValue={params.question}
            placeholder="Can I get my money out today?"
          />
        </label>
        <button className="rounded border p-2">Answer from facts</button>
      </form>
      {params.question && (
        <section>
          <h2>Answer from this snapshot</h2>
          {answer(view.snapshot, params.question).sentences.map((s, i) => (
            <p key={i}>
              {s.citations
                .map((id) => {
                  const fact = view.facts.find((f) => f.id === id)
                  const position = view.snapshot.positions.find((p) => p.id === fact?.positionId)
                  return fact && position
                    ? displayCapitalFact(fact, position)
                    : fact?.text ?? s.text
                })
                .join(' ')}
              <small className="block text-slate-500">Raw: {s.text}</small>{' '}
              <small>[{s.citations.join(', ')}]</small>
            </p>
          ))}
        </section>
      )}
    </main>
  )
}
