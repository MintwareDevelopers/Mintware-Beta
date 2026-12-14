import { check } from '../../../lib/agentic/monitor/checks'
import { scenarios } from './fixtures'
export function evaluate() {
  const results = scenarios.map(s => { const actual = check(s.snapshot).map(f => `${f.reason}:${f.severity}:${f.route.join(',')}`); return { name: s.name, actual, expected: s.expected, pass: JSON.stringify(actual) === JSON.stringify(s.expected) } })
  return { passed: results.filter(r => r.pass).length, total: results.length, costMicrousd: 0, results }
}
