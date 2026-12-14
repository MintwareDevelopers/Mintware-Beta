// Computation only. The parent owns delivery and kills this process on timeout.
import { getWeeklyMeasures, weeklyMeasures, weekBounds } from '../lib/agentic/supervisor/weekly'
import { supervisorStore } from '../lib/agentic/supervisor/store'
const {week, root, backend = 'local'} = JSON.parse(process.argv[2]) as {
  week: string; root: string; backend?: 'local' | 'supabase'
}
const report = backend === 'local' ? await getWeeklyMeasures(week, root) : weeklyMeasures(
  await supervisorStore(backend, root).entries({
    since: new Date(weekBounds(week).start - 7 * 86400000).toISOString(),
  }), week,
)
if (backend === 'supabase') report.limits.push(
  'Hosted report uses bounded journal history since the previous week plus current projection state; citations are relative to this window.',
)
console.log(JSON.stringify(report))
