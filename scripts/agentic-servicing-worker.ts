import { RedemptionWatchSchema, type RedemptionWatch } from '../lib/agentic/redemption/read'
// Read-only chain worker. The supervisor owns the per-entry servicing lock and kills
// this process on timeout before releasing it; only complete log chunks persist.
import { z } from 'zod'
import { registry } from '../lib/agentic/supervisor/registry'
import { getMarketReport, servicingResult } from '../lib/agentic/servicing/service'
const input = z.object({entry:z.string(),root:z.string(),budget:z.number().int().positive(),redemptionWatches:z.array(z.custom<RedemptionWatch>(v=>RedemptionWatchSchema.safeParse(v).success)).optional(),fork:z.string().optional()}).strict().parse(JSON.parse(process.argv[2]))
const entry = registry.find(e => e.id === input.entry && e.kind !== 'card_fixture')
if (!entry) throw Error('registered_engine_required')
if (process.env.AGENTIC_MONITOR_TENANT_ID) throw Error('supervisor_requires_local_file_mode_unset_monitor_tenant')
const timer = setTimeout(() => { console.error('servicing_timeout'); process.exit(124) }, input.budget)
const report = await getMarketReport(entry.id, {...input, cache:true})
if (!report.activity) throw Error('servicing_event_history_unavailable')
console.log(JSON.stringify(servicingResult(entry,report)))

clearTimeout(timer)
