import { RwaBrowse } from '@/components/rwa/RwaBrowse'
import { holderListing } from '@/lib/agentic/holder/listing'

// /app/rwas — the real-world-asset section's front page: what it is, then every asset with a market.
export const dynamic = 'force-dynamic'
export default function RwasHome() {
  const listing = process.env.AGENTIC_WRAP_UI_ENABLED === 'true' ? holderListing('base-test-rwa-wrapper') : null
  return <RwaBrowse wrapper={listing === 'pending' ? 'pending' : listing ? 'live' : null} />
}
