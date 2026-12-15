'use client'

import { useId, useRef, useState, type FormEvent } from 'react'
import type { QuestionReply } from '@/lib/agentic/questions/service'

export function MarketQuestions({ engine }: { engine: string }) {
  const id = useId()
  const [question, setQuestion] = useState('')
  const [reply, setReply] = useState<QuestionReply | null>(null)
  const [pending, setPending] = useState(false)
  const sending = useRef(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || !question.trim()) return
    sending.current = true
    setPending(true); setReply(null)
    try {
      const response = await fetch('/api/agentic/questions', { method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine, question }) })
      const data = await response.json()
      if (!response.ok) throw Error('unavailable')
      setReply(data)
      setQuestion('')
    } catch {
      setReply({ status: 'unavailable', message: "We can't answer that here right now. Leave out links, addresses and contact details, or try again later." })
    } finally { sending.current = false; setPending(false) }
  }
  return <section className="rounded-2xl border border-black/10 p-5 my-5" aria-labelledby={`${id}-heading`}>
    <div className="text-[11px] font-semibold tracking-wide mb-2">TESTNET</div>
    <h2 id={`${id}-heading`} className="text-base font-semibold">Ask about this market</h2>
    <p id={`${id}-help`} className="text-sm text-gray-600 mt-2">Answers use reviewed facts. Other questions go to the team inbox. Don’t include personal details, addresses or links. This is not investment advice.</p>
    <form onSubmit={submit} className="mt-3">
      <label htmlFor={id} className="block text-sm font-medium mb-1">Your question</label>
      <textarea id={id} value={question} onChange={e => setQuestion(e.target.value)} required maxLength={300}
        rows={2} aria-describedby={`${id}-help ${id}-count`} disabled={pending}
        className="w-full rounded-lg border border-gray-300 bg-transparent p-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600" />
      <div className="flex items-center justify-between mt-2">
        <span id={`${id}-count`} className="text-xs text-gray-600">{question.length}/300</span>
        <button type="submit" disabled={pending || !question.trim()} className="rounded-lg bg-indigo-700 text-white px-4 py-2 text-sm disabled:opacity-50">{pending ? 'Sending…' : 'Ask question'}</button>
      </div>
    </form>
    <div role="status" aria-live="polite" aria-busy={pending} className="text-sm mt-3">
      {reply?.status === 'answered' ? reply.answers.map((answer, index) => <div key={index} className="mt-2">
        <p>{answer.text}</p>
        <ul className="mt-1">{answer.sources.map(source => <li key={`${source.label}:${source.url}`}>
          Source: <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline">{source.label}</a>
        </li>)}</ul>
      </div>) : reply?.message}
    </div>
  </section>
}
