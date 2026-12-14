import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { getWeeklyMeasures, weeklyJson, weeklyMarkdown } from '../lib/agentic/supervisor/weekly'
const {values} = parseArgs({options: {
  week: {type: 'string'}, 'state-dir': {type: 'string'}, markdown: {type: 'boolean'},
  'minutes-config': {type: 'string'},
}, strict: true, allowPositionals: false})
if (!values.week) throw Error('--week YYYY-Www is required')
const minutes = values['minutes-config'] ? JSON.parse(await readFile(values['minutes-config'], 'utf8')) : undefined
const report = await getWeeklyMeasures(values.week, values['state-dir'], minutes)
console.log(values.markdown ? weeklyMarkdown(report) : weeklyJson(report))
