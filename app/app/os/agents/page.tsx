import { AgentsView } from '@/components/os/AgentsView'
import { Unavailable } from '@/components/os/ui'
import { loadOs } from '@/lib/agentic/os/load'
export const dynamic = 'force-dynamic'
export default async function OsAgents() { const d = await loadOs(); return d ? <AgentsView data={d} /> : <Unavailable /> }
