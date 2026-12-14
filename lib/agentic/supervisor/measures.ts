import { project } from './inbox'
import { audiences, skills } from './registry'
export function measures(events: Record<string, unknown>[], now = Date.now()) {
  const items = project(events, now)
  const open = items.filter((i) => ['open', 'acknowledged'].includes(i.state))
  const cycles = events.filter((e) => e.kind === 'supervisor_skill')
  const responses = new Map<string, number>()
  for (const event of events)
    if (event.kind === 'inbox') {
      const item = event.item as import('./inbox').Item
      if (item.respondedAt !== undefined)
        responses.set(`${item.id}:${item.createdAt}`, item.respondedAt - item.createdAt)
    }
  const response = [...responses.values()].sort((a, b) => a - b)
  const mid = Math.floor(response.length / 2)
  const questions = events.filter(e => e.kind === 'servicing_question' &&
    (e.status === 'answered' || e.status === 'routed'))
  const answered = questions.filter(e => e.status === 'answered').length
  const routed = questions.filter(e => e.status === 'routed')
  const reasons = new Map<string, number>()
  for (const question of routed) {
    const reason = typeof question.reason === 'string' ? question.reason : 'unknown'
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
  }
  return {
    servicingQuestions: {
      answered, routed: routed.length, total: questions.length,
      automationShare: questions.length ? answered / questions.length : null,
      routeReasons: Object.fromEntries(reasons),
    },
    automaticShare: Object.fromEntries(
      skills.map((skill) => {
        const rows = cycles.filter((c) => c.skill === skill)
        const total = rows.reduce((n, c) => n + Number(c.decisions), 0)
        const auto = rows.reduce((n, c) => n + Number(c.automatic), 0)
        return [skill, { automatic: auto, total, share: total ? auto / total : null }]
      }),
    ),
    openPerAudience: Object.fromEntries(
      audiences.map((a) => [a, open.filter((i) => i.audience === a).length]),
    ),
    medianDetectionToActionOrEscalationMs: response.length
      ? response.length % 2
        ? response[mid]
        : (response[mid - 1] + response[mid]) / 2
      : null,
    awaitingSignature: open
      .filter((i) => i.type === 'prepared')
      .map((i) => ({ id: i.id, ageMs: now - i.createdAt, expiresAt: i.expiresAt })),
    idleShareBps: Object.fromEntries(
      cycles.filter((c) => c.skill === 'ops').map((c) => [String(c.entry), c.idleShareBps ?? null]),
    ),
  }
}
