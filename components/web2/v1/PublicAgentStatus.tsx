'use client'

import { useEffect, useState } from 'react'
import { publicStatusCopy, type PublicAgentStatuses } from '@/lib/agentic/public-status'

export function PublicAgentStatus({ statuses, engine, chainId }: {
  statuses: PublicAgentStatuses
  engine: string
  chainId: number
}) {
  // Start from server time for hydration, then age the observation without database polling.
  const [now, setNow] = useState(statuses?.fetchedAt ?? 0)
  useEffect(() => {
    if (!statuses) return
    const update = () => setNow(Date.now())
    update()
    const timer = setInterval(update, 1000)
    window.addEventListener('focus', update)
    return () => { clearInterval(timer); window.removeEventListener('focus', update) }
  }, [statuses])
  if (!statuses) return null
  const row = statuses.rows.find(r => r.engine === engine.toLowerCase() && r.chain_id === chainId)
  return <p className="mt-3 text-[12px] leading-relaxed" style={{ color: 'var(--mw-ink-3)' }}>
    {publicStatusCopy(row, now)}
  </p>
}
