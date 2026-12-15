import { notFound } from 'next/navigation'
import { issuerIdentity } from '@/lib/agentic/issuer/access'
import { issuerRepository } from '@/lib/agentic/issuer/repository'
export default async function Page() {
  const identity = await issuerIdentity()
  if (!identity) notFound()
  let records
  try { records = await issuerRepository(identity).list() } catch { notFound() }
  return <main className="mx-auto max-w-4xl space-y-6 p-8"><h1 className="text-3xl font-semibold">Issuer onboarding</h1>
    <p>Open your invitation’s asset link to start a new intake. Your organization ID and asset name are included in that link.</p>
    <ul>{records.map(r => <li key={`${r.tenantId}/${r.assetId}`}><a className="underline" href={`/app/agentic/onboarding/${r.assetId}?tenantId=${r.tenantId}`}>{r.assetId} · {r.status}</a></li>)}</ul>
  </main>
}
