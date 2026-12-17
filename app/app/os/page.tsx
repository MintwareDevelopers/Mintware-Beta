import { TodayView } from '@/components/os/TodayView'
import { Unavailable } from '@/components/os/ui'
import { loadOs, osAccess } from '@/lib/agentic/os/load'

export const dynamic = 'force-dynamic'
export default async function OsToday() {
  const [access, data] = await Promise.all([osAccess(), loadOs()])
  return data ? <TodayView data={data} preview={access.mode === 'preview'} /> : <Unavailable />
}
