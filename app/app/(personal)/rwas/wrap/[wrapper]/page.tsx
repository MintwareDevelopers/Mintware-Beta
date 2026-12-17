import { notFound } from 'next/navigation'
import { holderListing } from '@/lib/agentic/holder/listing'
import { HolderWrap } from '@/components/rwa/HolderWrap'
export const dynamic = 'force-dynamic'
export default async function HolderWrapPage({ params }: { params: Promise<{wrapper: string}> }) {
  if (process.env.AGENTIC_WRAP_UI_ENABLED !== 'true') notFound()
  const listing = holderListing((await params).wrapper)
  if (!listing) notFound()
  return <section className="mx-auto max-w-3xl space-y-6 px-5 py-8 text-ink">
    <p className="font-bold text-amber-700">TESTNET ONLY · NO VALUE · UNAUDITED</p>
    <h1 className="text-[clamp(36px,4.4vw,56px)] leading-[1.02]">Wrap &amp; redeem</h1>
    <p>Mock issuer tokens for testing. External audit gates real value.</p>
    {listing === 'pending' ? <p role="status">Not deployed yet</p> : <HolderWrap listing={listing} />}
  </section>
}
