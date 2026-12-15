import { AppContainer } from '@/components/web2/AppShell'
import { V1Discover } from '@/components/web2/v1/V1Discover'
import { getPublicAgentStatuses } from '@/lib/agentic/public-status-server'

// Markets — the app's home: live MarketEngine markets plus the screened watchlist. Every "Launch app" lands here.
export const metadata = { title: 'Mintware — Markets' }
export const dynamic = 'force-dynamic'

export default async function MarketsPage() {
  const agentStatuses = await getPublicAgentStatuses()
  return (
    <AppContainer>
      <V1Discover agentStatuses={agentStatuses} />
    </AppContainer>
  )
}
