import { notFound } from 'next/navigation'
import { HostedIssuerPage } from '@/lib/agentic/issuer/page'
import { OnboardingClient } from './OnboardingClient'
export default async function Page({ params, searchParams }: { params: Promise<{ assetId: string }>; searchParams: Promise<{ tenantId?: string }> }) {
  const { assetId } = await params
  if (process.env.AGENTIC_STORE === 'supabase') return HostedIssuerPage({ assetId, tenantId: (await searchParams).tenantId })
  if (process.env.VERCEL || process.env.AGENTIC_ONBOARDING_ENABLED !== 'true') notFound()
  return <OnboardingClient assetId={assetId} />
}
