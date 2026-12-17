import { AppContainer } from '@/components/web2/AppShell'
import { MarketDetail } from '@/components/earn/MarketDetail'
import { getPublicAgentStatuses } from '@/lib/agentic/public-status-server'

export const metadata = { title: 'Market · Mintware' }
export const dynamic = 'force-dynamic'

export default async function MarketDetailPage({ params }: { params: Promise<{ pool: string }> }) {
  const [{ pool }, agentStatuses] = await Promise.all([params, getPublicAgentStatuses()])
  return <AppContainer><MarketDetail slug={pool} agentStatuses={agentStatuses} /></AppContainer>
}
