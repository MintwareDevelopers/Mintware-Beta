import Link from 'next/link'
import { RwaOverview } from '@/components/rwa/RwaOverview'
import { holderListing } from '@/lib/agentic/holder/listing'

export const dynamic = 'force-dynamic'
export default function RwasHome() {
  const wrapper = process.env.AGENTIC_WRAP_UI_ENABLED === 'true' ? holderListing('base-test-rwa-wrapper') : null
  return <>
    <RwaOverview />
    {wrapper ? <section className="mx-auto max-w-[1160px] px-8 py-8 text-ink">
      <p className="text-sm font-semibold text-peri-deep">TESTNET ONLY · NO VALUE</p>
      <h2 className="mt-2 text-xl font-semibold">Holder wrap &amp; redeem</h2>
      <p className="my-3 text-ink-mid">{wrapper === 'pending' ? 'Not deployed yet' : 'Mock issuer wrapper · Base Sepolia · unaudited'}</p>
      <Link className="mw-btn" href="/app/rwas/wrap/base-test-rwa-wrapper">View test wrapper</Link>
      <Link className="mw-btn ml-3" href="/app/rwas/issue">Set up an issuer wrapper</Link>
    </section> : null}
  </>
}
