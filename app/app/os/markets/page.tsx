import { MarketsView } from '@/components/os/MarketsView'
import { Unavailable } from '@/components/os/ui'
import { osPageData } from '@/lib/agentic/os/load'

export const dynamic = 'force-dynamic'
export default async function OsMarkets() {
  const r = await osPageData()
  if (!r) return null // signed out or not an operator: the layout shows sign-in, and no data leaves the server
  return r.data ? <MarketsView watched={r.data.markets} /> : <Unavailable />
}
