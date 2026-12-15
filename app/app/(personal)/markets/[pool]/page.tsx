import { AppContainer } from '@/components/web2/AppShell'
import { V1PoolDetail } from '@/components/web2/v1/V1PoolDetail'
import { getPublicAgentStatuses } from '@/lib/agentic/public-status-server'

export const metadata = { title: 'Mintware — Market' }
export const dynamic = 'force-dynamic'

export default async function MarketDetailPage({ params }: { params: Promise<{ pool: string }> }) {
  const [{ pool }, agentStatuses] = await Promise.all([params, getPublicAgentStatuses()])
  return (
    <AppContainer>
      <V1PoolDetail slug={pool} agentStatuses={agentStatuses} questionsEnabled={process.env.AGENTIC_QUESTIONS_ENABLED === 'true'} />
    </AppContainer>
  )
}
