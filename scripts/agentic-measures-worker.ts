// Computation only. The parent owns delivery and kills this process on timeout.
import { getWeeklyMeasures } from '../lib/agentic/supervisor/weekly'
const {week, root} = JSON.parse(process.argv[2]) as {week: string; root: string}
console.log(JSON.stringify(await getWeeklyMeasures(week, root)))
