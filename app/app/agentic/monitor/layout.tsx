import type { ReactNode } from 'react'
import { requireFeature } from '@/lib/agentic/ui/featureGate'

export default async function Layout({ children }: { children: ReactNode }) {
  await requireFeature('AGENTIC_MONITOR_ENABLED')
  return children
}
