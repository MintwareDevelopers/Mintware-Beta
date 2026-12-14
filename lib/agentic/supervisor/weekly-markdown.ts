import type { WeeklyReport } from './weekly'

type Metric = WeeklyReport['metrics'][string]
const count = (n: number | null) => n === null ? 'No data' : String(n)
const percent = (n: number | null) => n === null ? 'No data' : `${(n * 100).toFixed(1)}%`
const points = (n: number | null) => n === null ? 'No data' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(1)} pp`
const money = (n: number | null) => n === null ? 'No data' : `$${n.toFixed(2)}`
const usage = (usd: number | null, calls: number | null) => usd === null || calls === null ? 'No data' : `${money(usd)} / ${calls} calls`
const duration = (n: number | null) => n === null ? 'No data' : n < 1000 ? `${n} ms` : n < 60000 ? `${(n / 1000).toFixed(1)} s` : `${(n / 60000).toFixed(1)} min`
const plain = (s: string) => s.replace(/[_-]/g, ' ').replace(/:/g, ': ')
const reasonLabel = (s: string) => s.startsWith('critical_grace_expired:') ? 'Appraisal grace period expired' : ({
  out_of_band: 'Price outside approved range', paused: 'Paused', engine_paused: 'Engine paused', stale: 'Stale data',
  pool_mark_deviation: 'Pool price too far from approved mark',
  rebalance_swap_exceeds_slippage: 'Rebalance exceeds slippage limit',
  'execution-failed': 'Action failed', 'funding-read': 'Funding check failed',
}[s] ?? plain(s).replace(/^read: /, 'Read failed: ').replace(/^skill error: /, 'Skill failed: '))
const safe = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '&#124;').replaceAll('`', '&#96;').replace(/\s+/g, ' ')
const shortId = (id: string) => { const [index, hash] = id.split(':'); return `${hash.slice(0, 10)} [${index}]` }

/** Compact presentation only: original keys, values and full provenance remain in JSON. */
export function weeklyMarkdown(report: WeeklyReport) {
  const m = report.metrics
  const value = (key: string) => m[key]?.current.value ?? null
  const change = (key: string) => m[key]?.change.value ?? null
  const names = (prefix: string, suffix: string) => Object.keys(m).filter(k => k.startsWith(prefix) && k.endsWith(suffix)).map(k => k.slice(prefix.length, -suffix.length))
  const skills = names('automatic.skill.', '.total'), engines = names('automatic.engine.', '.total')
  const appendix: string[] = []
  const wrap = (text: string, width = 140) => text.match(new RegExp(`.{1,${width}}(?:\\s|$)|.{1,${width}}`, 'g'))?.map(s => s.trimEnd()) ?? ['']
  const cite = (label: string, metrics: Metric[]) => {
    const ids = [...new Set(metrics.flatMap(metric => metric.change.entries))]
    appendix.push(...wrap(`${safe(label)}: ${ids.map(shortId).join(', ') || 'No data'}`), '')
  }
  // Long labels receive a numbered expansion instead of widening the source table.
  const cell = (text: string, max = 38) => {
    const escaped = safe(text)
    if (escaped.length <= max) return escaped
    const id = `L${labels.length + 1}`
    labels.push(`${id}: ${escaped}`)
    return `${escaped.slice(0, max - id.length - 5)}… [${id}]`
  }
  const labels: string[] = []
  const top = report.escalationReasons.filter(r => (r.current.value ?? 0) > 0).slice(0, 2)
  const idle = engines.filter(e => value(`idleBps.${e}.average`) !== null)
  const lines = [`# Weekly measures — ${report.week}`, '## Summary',
    `- Automatic: ${percent(value('automatic.all.share'))} (${points(change('automatic.all.share'))} vs ${report.previousWeek}).`,
    `- Escalated decisions: ${count(value('automatic.all.escalate'))}; top reasons: ${top.map(r => `${cell(reasonLabel(r.reason), 40)} (${r.current.value})`).join('; ') || 'No data'}.`,
    `- Time to action or escalation: median ${duration(value('responseMs.all.median'))}; worst ${duration(value('responseMs.all.worst'))}.`,
    `- Idle capital: ${idle.length === 1 ? percent(value(`idleBps.${idle[0]}.average`)! / 10000) + ' average (' + cell(idle[0]) + ')' : idle.length ? `${percent(Math.min(...idle.map(e => value(`idleBps.${e}.average`)!)) / 10000)}–${percent(Math.max(...idle.map(e => value(`idleBps.${e}.average`)!)) / 10000)} average across ${idle.length} engines (per-engine below)` : 'No data'}.`,
    `- Human actions: ${count(value('human.all.count'))}; estimated minutes: ${count(value('human.all.estimatedMinutes'))}.`,
    `- Model cost: ${usage(value('cost.all.costUsd'), value('cost.all.calls'))}; per decision ${money(value('cost.all.usdPerDecision'))}.`,
    '', `Compared with ${report.previousWeek}. No data means unobserved or unknown. Changes in share are percentage points.`,
  ]
  cite('Summary: automatic', [m['automatic.all.share'], m['automatic.all.escalate']])
  cite('Summary: response', [m['responseMs.all.median'], m['responseMs.all.worst']])
  const table = (title: string, headers: string[], rows: string[][]) => {
    lines.push('', `## ${title}`, '', `| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${row.join(' | ')} |`))
  }
  for (const [group, subjects] of [['skill', skills], ['engine', engines]] as const) {
    table(`Automatic share by ${group}`, [group === 'skill' ? 'Skill' : 'Engine', 'Auto', 'Ask', 'Escalate', 'Total', 'Automatic', 'Change'], subjects.map(name => {
      const key = `automatic.${group}.${name}`
      cite(`Automatic ${group}: ${name}`, ['auto', 'ask', 'escalate', 'unknown', 'total', 'share'].map(s => m[`${key}.${s}`]))
      return [cell(name), ...['auto', 'ask', 'escalate', 'total'].map(s => count(value(`${key}.${s}`))), percent(value(`${key}.share`)), points(change(`${key}.share`))]
    }))
  }
  lines.push('', 'Historical unknown routing can leave ask/escalate unknown even when total and automatic share are known.')
  table('Escalation reasons', ['Reason', 'Count', 'Skills', 'Engines', 'New this week'], report.escalationReasons.map(r => {
    cite(`Escalation: ${reasonLabel(r.reason)} (${r.reason}); skills: ${r.skills.join(', ')}; engines: ${r.engines.join(', ')}`, [r])
    return [cell(reasonLabel(r.reason), 44), count(r.current.value), cell(r.skills.join(', ') || 'No data', 22), cell(r.engines.join(', ') || 'Unassigned', 34), r.newThisWeek === null ? 'No data' : r.newThisWeek ? 'Yes' : 'No']
  }))
  if (!report.escalationReasons.length) lines.push('', 'No data.')
  lines.push('', 'Reason counts include guard/read failures; one decision may have several reasons.', 'Skills/engines cover both compared weeks. New means absent in the previous observed week.')
  table('Time to action or escalation', ['Skill', 'Median', 'Worst', 'Median change', 'Worst change'], [...skills, 'unknown', 'all'].map(skill => {
    const key = `responseMs.${skill}`
    cite(`Response: ${skill}`, [m[`${key}.median`], m[`${key}.worst`]])
    return [skill, duration(value(`${key}.median`)), duration(value(`${key}.worst`)), duration(change(`${key}.median`)), duration(change(`${key}.worst`))]
  }))
  table('Idle capital', ['Engine', 'Start', 'End', 'Average', 'Average change'], engines.map(engine => {
    const key = `idleBps.${engine}`
    cite(`Idle: ${engine}`, ['start', 'end', 'average'].map(s => m[`${key}.${s}`]))
    const fraction = (n: number | null) => n === null ? null : n / 10000
    return [cell(engine), ...['start', 'end', 'average'].map(s => percent(fraction(value(`${key}.${s}`)))), points(fraction(change(`${key}.average`)))]
  }))
  const humanSubjects = ['all', ...engines.map(e => `engine.${e}`)]
  table('Human actions', ['Scope', 'Count', 'Change', 'Estimated minutes', 'Minutes change'], humanSubjects.map(subject => {
    const key = `human.${subject}`
    cite(`Human actions: ${subject}`, Object.entries(m).filter(([k]) => k.startsWith(key + '.')).map(([, v]) => v))
    return [cell(subject.replace('engine.', '')), ...['count', 'estimatedMinutes'].flatMap(s => [count(value(`${key}.${s}`)), count(change(`${key}.${s}`))])]
  }))
  lines.push('', 'Estimated minutes per action (not measured time):', ...Object.entries(report.minutesPerAction).map(([type, minutes]) => `- ${plain(type)}: ${minutes}`))
  table('Model cost', ['Scope', 'Cost / calls', 'Per decision', 'Cost change'], ['all', ...skills.map(s => `skill.${s}`), ...engines.map(e => `engine.${e}`)].map(subject => {
    const key = `cost.${subject}`
    cite(`Cost: ${subject}`, ['calls', 'costUsd', 'callsPerDecision', 'usdPerDecision'].map(s => m[`${key}.${s}`]))
    return [cell(subject.replace('skill.', 'Skill: ').replace('engine.', 'Engine: ')), usage(value(`${key}.costUsd`), value(`${key}.calls`)), money(value(`${key}.usdPerDecision`)), money(change(`${key}.costUsd`))]
  }))
  table('Servicing questions', ['Scope', 'Answered', 'Routed', 'Total', 'Answered share', 'Change'], humanSubjects.map(subject => {
    const key = `questions.${subject}`
    cite(`Questions: ${subject}`, ['answered', 'routed', 'total', 'share'].map(s => m[`${key}.${s}`]))
    return [cell(subject.replace('engine.', '')), ...['answered', 'routed', 'total'].map(s => count(value(`${key}.${s}`))), percent(value(`${key}.share`)), points(change(`${key}.share`))]
  }))
  if (report.questionRouteReasons.length) table('Question routing reasons', ['Reason', 'Count', 'Change'], report.questionRouteReasons.map(r => {
    cite(`Question reason: ${r.reason}`, [r])
    return [cell(reasonLabel(r.reason)), count(r.current.value), count(r.change.value)]
  }))
  lines.push('', '## Limits', '', ...report.limits.flatMap(limit => wrap(safe(limit))), '', '## Appendix — journal citations', '',
    'Grouped by table row; includes both weeks for comparisons. Format: first 10 hash characters [zero-based journal index].',
    'Full hashes and all numeric figures remain unchanged in JSON output.', '', ...appendix)
  if (labels.length) lines.push('### Expanded labels', '', ...labels.flatMap(label => [...wrap(label), '']))
  return lines.join('\n') + '\n'
}
