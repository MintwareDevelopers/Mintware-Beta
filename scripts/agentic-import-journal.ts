import { parseArgs } from 'node:util'
import { importJournal } from '../lib/agentic/ops/import-journal'
import { SupabaseOpsStore } from '../lib/agentic/ops/supabase-store'
const {values} = parseArgs({options: {
  journal: {type: 'string'}, apply: {type: 'boolean', default: false},
}})
if (!values.journal) throw Error('--journal <path/to/cycles.jsonl> required')
// No dotenv loading. Dry-run never creates a service client or makes a network call.
console.log(JSON.stringify(await importJournal(values.journal, values.apply ? new SupabaseOpsStore() : undefined)))
