import { notFound } from 'next/navigation'
import { HostedIssuerPage } from '@/lib/agentic/issuer/page'
import DossierClient from './DossierClient'
export default async function Page({ params, searchParams }: { params: Promise<{ assetId: string }>; searchParams: Promise<{ tenantId?: string }> }) {
  if (process.env.AGENTIC_STORE === 'supabase') return HostedIssuerPage({ assetId: (await params).assetId, tenantId: (await searchParams).tenantId })
  if (process.env.VERCEL || process.env.AGENTIC_DOSSIER_ENABLED !== 'true') notFound()
  return <DossierClient params={params} />
}
