import type { consoleAlerts } from '@/lib/agentic/supervisor/alert-model'
import { AcknowledgeAction } from './AcknowledgeAction'

export function AlertsPanel({alerts, hosted}: {alerts: ReturnType<typeof consoleAlerts>; hosted: boolean}) {
  return <section aria-labelledby="alerts-title" className="rounded-2xl border border-[#F1CFC3] bg-[#FFF7F3] p-6">
    <h2 id="alerts-title" className="text-2xl font-semibold">Alerts</h2>
    <p className="mt-2 text-slate-600">Unacknowledged escalations, newest first. Alerts remain visible here even when webhook delivery is off. Acknowledging does not clear the blocker.</p>
    {!alerts.length && <p className="mt-4">No unacknowledged escalations in the available journal.</p>}
    <ul className="mt-4 space-y-4">{alerts.map(alert => <li key={alert.id} className="rounded-xl border border-[#E4E4F2] bg-white p-4">
      <h3 className="font-semibold">{alert.title}</h3>
      <p className="mt-1 text-sm text-slate-600">{alert.market} · <time dateTime={new Date(alert.createdAt).toISOString()}>{new Date(alert.createdAt).toISOString()}</time></p>
      <p className="mt-2 text-sm">Delivery: {alert.delivery}</p>
      {hosted && <AcknowledgeAction id={alert.id} />}
    </li>)}</ul>
  </section>
}
