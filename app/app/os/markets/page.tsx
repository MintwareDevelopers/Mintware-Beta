import { MarketsView } from '@/components/os/MarketsView'
import { Unavailable } from '@/components/os/ui'
import { loadOs } from '@/lib/agentic/os/load'
export const dynamic = 'force-dynamic'
export default async function OsMarkets() { const d = await loadOs(); return d ? <MarketsView watched={d.markets} /> : <Unavailable /> }
