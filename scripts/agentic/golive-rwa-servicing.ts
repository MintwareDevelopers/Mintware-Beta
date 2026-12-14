// Isolated, read-only rehearsal worker; the legacy RWA verifier takes public trust via env.
import { z } from 'zod'
import { getMarketReport, servicingResult } from '../../lib/agentic/servicing/service'
import { registry } from '../../lib/agentic/supervisor/registry'
import { assertLocalForkRpc } from '../../lib/agentic/chains'
const input=z.object({fork:z.string(),root:z.string(),fromBlock:z.string().regex(/^\d+$/)}).strict().parse(JSON.parse(process.argv[2]))
assertLocalForkRpc(input.fork)
const entry=registry.find(e=>e.id==='rwa-engine')!
const report=await getMarketReport(entry.id,{...input,fromBlock:BigInt(input.fromBlock)})
if(!report.activity)throw Error('servicing_event_history_unavailable')
console.log(JSON.stringify(servicingResult(entry,report)))
