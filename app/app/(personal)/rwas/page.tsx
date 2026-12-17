import Link from 'next/link'
import { RwaOverview } from '@/components/rwa/RwaOverview'
import { holderListing } from '@/lib/agentic/holder/listing'

export const dynamic = 'force-dynamic'
export default function RwasHome() {
  const wrapper = process.env.AGENTIC_WRAP_UI_ENABLED === 'true' ? holderListing('base-test-rwa-wrapper') : null
  return <>
    <RwaOverview />
    {wrapper ? <section className="mx-auto max-w-[1160px] px-8 max-[640px]:px-3 py-8 text-ink">
      <div className="rounded-[24px] p-7 max-sm:p-5" style={{ background: '#E9EEFD' }}>
        <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold bg-white" style={{ color: 'var(--mw-ink-3)' }}>Test network only. No value.</span>
        <h2 className="mt-4 text-[clamp(26px,3vw,36px)] leading-[1.05]">Wrap and redeem</h2>
        <p className="mt-2 text-[16px]" style={{ color: 'var(--mw-ink-2)' }}>{wrapper === 'pending' ? 'Not deployed yet.' : 'A test issuer wrapper on Base Sepolia. Unaudited.'}</p>
        <div className="mt-5 flex flex-wrap gap-3"><Link className="ew-btn" href="/app/rwas/wrap/base-test-rwa-wrapper">See the test wrapper</Link><Link className="ew-btn-2" href="/app/rwas/issue">Set up an issuer wrapper</Link></div>
      </div>
    </section> : null}
  </>
}
