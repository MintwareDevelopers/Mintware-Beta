import { OpsStore } from '../ops/store'
import { SupabaseOpsStore } from '../ops/supabase-store'
import type { SupervisorStore } from '../ops/journal'

// Explicit CLI selection overrides the server environment. No fallback on hosted failures.
export function supervisorStore(
  backend = process.env.AGENTIC_STORE ?? 'local',
  root = process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor',
): SupervisorStore {
  if (backend === 'local') return new OpsStore(root)
  if (backend === 'supabase') return new SupabaseOpsStore(root)
  throw Error('invalid_agentic_store')
}
