import { notFound } from 'next/navigation'
import { IssuerWrap } from '@/components/rwa/IssuerWrap'
import { issuerAdmissions } from '@/lib/agentic/issuer/admissions'
export const dynamic = 'force-dynamic'
export default async function IssuerWrapPage() {
  if (process.env.AGENTIC_WRAP_UI_ENABLED !== 'true') notFound()
  return <section className="mx-auto max-w-3xl space-y-6 px-5 py-8 text-ink">
    <p className="font-bold text-amber-700">TESTNET ONLY · NO VALUE · UNAUDITED</p>
    <h1 className="text-[clamp(36px,4.4vw,56px)] leading-[1.02]">Wrap an existing token</h1>
    <p>Issuer setup · Base Sepolia. Your wallet signs the deployment. Drafts stay in this browser.</p>
    <IssuerWrap admissions={issuerAdmissions()} />
  </section>
}
