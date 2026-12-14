import type { Evidence } from '@/lib/agentic/console/model'

export function Source({ id, evidence, children = 'Evidence' }: {
  id: string; evidence: Evidence[]; children?: React.ReactNode
}) {
  return evidence.some(e => e.id === id)
    ? <a className="text-[#5B5BE6] underline underline-offset-4" href={`#source-${id}`}>{children}</a>
    : <span title="Internal record unavailable">{children}</span>
}
