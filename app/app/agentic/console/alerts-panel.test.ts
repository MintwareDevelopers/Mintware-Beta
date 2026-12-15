import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { load } from 'cheerio'
import { AlertsPanel } from './alerts-panel'
import { ConsoleView } from './view'
import { consoleAlerts } from '@/lib/agentic/supervisor/alert-model'
import type { Item } from '@/lib/agentic/supervisor/inbox'
vi.mock('./AcknowledgeAction', () => ({AcknowledgeAction: ({id}: {id: string}) => `Acknowledge ${id}`}))
const item: Item = {id: 'a', scope: 'base-engine', key: 'test', audience: 'engineer', recipient: 'private', type: 'escalation', title: 'Test escalation: please verify alert delivery.', evidence: [], createdAt: 1, updatedAt: 1, state: 'open', blocking: true}
it('shows only unacknowledged escalations, newest first, without requiring webhook configuration', () => {
  const events = [item, {...item, id: 'b', createdAt: 2}, {...item, id: 'ack', state: 'acknowledged'}, {...item, id: 'clear', state: 'cleared'}, {...item, id: 'notice', type: 'notice'}].map(item => ({kind: 'inbox', item}))
  const alerts = consoleAlerts(events)
  expect(alerts.map(a => a.id)).toEqual(['b', 'a'])
  expect(alerts.map(a => a.delivery)).toEqual(['Not sent', 'Not sent'])
  const html = renderToStaticMarkup(AlertsPanel({alerts, hosted: true})), $ = load(html)
  expect($('li')).toHaveLength(2)
  expect($('h2').text()).toBe('Alerts')
  expect(html).toContain('Acknowledge b'); expect(html).toContain('Delivery: Not sent')
  expect(html).not.toContain('private')
  expect(renderToStaticMarkup(AlertsPanel({alerts, hosted: false}))).not.toContain('Acknowledge b')
})
it('renders delivery status and an empty state inside the inbox area', () => {
  const alerts = consoleAlerts([{kind: 'inbox', item}, {kind: 'alert_delivery', itemId: 'a', alertKind: 'new', status: 'delivered', attempts: 1}])
  const data = {decisions: [], markets: [], pipeline: [], evidence: [], notices: [], alerts}
  const html = renderToStaticMarkup(ConsoleView({data, area: 'inbox'}))
  expect(html).toContain('Delivery: Delivered')
  expect(html.indexOf('id="alerts-title"')).toBeLessThan(html.indexOf('Waiting on a person'))
  expect(renderToStaticMarkup(ConsoleView({data, area: 'markets'}))).not.toContain('id="alerts-title"')
  expect(renderToStaticMarkup(AlertsPanel({alerts: [], hosted: true}))).toContain('No unacknowledged escalations')
})
