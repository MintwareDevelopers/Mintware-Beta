import { OpsStore } from '../ops/store'

// Shared journal access without importing the supervisor runner or its fixture adapters.
export const supervisorStore = () =>
  new OpsStore(process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor')
