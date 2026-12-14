import { displayAmount, type AmountRow } from '@/lib/agentic/amounts'
import { amountDetail } from '@/lib/agentic/amount-display'

export function TokenAmounts({ rows }: { rows: AmountRow[] }) {
  if (!rows.length) return null
  return (
    <dl className="space-y-2">
      {rows.map((row, index) => (
        <div key={`${row.label}:${row.token}:${index}`}>
          <dt>{row.label}</dt>
          <dd>
            {displayAmount(row.chainId, row)}
            <small className="block break-all text-slate-500">{amountDetail(row)}</small>
          </dd>
        </div>
      ))}
    </dl>
  )
}
