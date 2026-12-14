import { launchFixtureProvider } from '../modelGateway'
/** Recorded gateway output is explanatory data only. It never re-enters decide or execute. */
export async function diagnosis(reasons: string[]) {
  if (!reasons.length) return null
  const provider = launchFixtureProvider({
    note: 'Operations are blocked by a deterministic guard or simulation. Check the recorded reason, the pinned engine state, mark freshness, and admission configuration before running a new cycle.',
  })
  // The fixture gateway ignores its domain input; no paid provider can be selected here.
  const result = await provider.propose({} as Parameters<typeof provider.propose>[0])
  return { provider: 'fixture', costMicrousd: 0, reasons, output: result, authority: 'record_only' }
}
