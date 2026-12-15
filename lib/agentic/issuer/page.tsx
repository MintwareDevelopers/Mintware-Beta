import { notFound } from 'next/navigation'
import { issuerIdentity } from './access'
import { issuerRepository } from './repository'
import { HostedIssuerClient } from '@/app/app/agentic/onboarding/[assetId]/HostedIssuerClient'
export async function HostedIssuerPage({ assetId, tenantId }: { assetId: string; tenantId?: string }) {
  const identity = await issuerIdentity()
  if (!identity || !tenantId) notFound()
  let record
  try {
    const repository = issuerRepository(identity)
    const scope = { tenantId, assetId }
    record = await repository.execute(scope, { action: 'read' })
  } catch { notFound() }
  return <HostedIssuerClient tenantId={tenantId} assetId={assetId} initial={record} admin={identity.admin} />
}
