import { loadRedemptionWatches } from '../lib/agentic/redemption/config'
import { parseArgs } from 'node:util'
import type { Address } from 'viem'
import { getMarketReport } from '../lib/agentic/servicing/service'
import { reportMarkdown } from '../lib/agentic/servicing/report'
import { ask } from '../lib/agentic/servicing/answers'
import { registry } from '../lib/agentic/supervisor/registry'
import { OpsStore } from '../lib/agentic/ops/store'

const {values} = parseArgs({options:{redemptions:{type:'string'},entry:{type:'string'},wallet:{type:'string'},question:{type:'string'},audience:{type:'string',default:'operations'},fork:{type:'string'},root:{type:'string'},markdown:{type:'boolean',default:false}}})
if (!values.entry || !registry.some(e=>e.id===values.entry && e.kind !== 'card_fixture')) throw Error('registered_engine_required')
if (values.wallet && !/^0x[0-9a-fA-F]{40}$/.test(values.wallet)) throw Error('invalid_wallet')
if (values.audience !== 'operations' && values.audience !== 'issuer') throw Error('invalid_audience')
const root = values.root ?? process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor'
const redemptionWatches = await loadRedemptionWatches(values.redemptions)
const report = await getMarketReport(values.entry,{redemptionWatches,wallet:values.wallet as Address|undefined,fork:values.fork,root})
const output = values.question ? await ask(report,values.question,registry.find(e=>e.id===values.entry)!,new OpsStore(root),values.audience) : report
console.log(values.markdown && !values.question ? reportMarkdown(report) : JSON.stringify(output,null,2))
