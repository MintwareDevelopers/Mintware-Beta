import { RecordsView } from '@/components/os/RecordsView'
import { Unavailable } from '@/components/os/ui'
import { loadOs } from '@/lib/agentic/os/load'
export const dynamic = 'force-dynamic'
export default async function OsRecords() { const d = await loadOs(); return d ? <RecordsView rows={d.records} /> : <Unavailable /> }
