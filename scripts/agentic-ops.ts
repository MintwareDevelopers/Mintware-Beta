import { parseArgs } from 'node:util'
import { isAddress, type Address } from 'viem'
import { cycle } from '../lib/agentic/ops/cycle'
import { monitorContext } from '../lib/agentic/monitor/repository'
const {values}=parseArgs({options:{engine:{type:'string'},fork:{type:'string'},'execute-local':{type:'boolean'},'withdrawals-pending':{type:'boolean'}}})
const [id,address]=values.engine?.split(':') ?? []
if(!id||!/^\d+$/.test(id)||!isAddress(address))throw Error('--engine <chainId:address> required')
const chainId=Number(id), tenant=process.env.AGENTIC_MONITOR_TENANT_ID
const findings=tenant ? (await monitorContext(tenant,chainId)).findings : undefined
try {console.log(JSON.stringify(await cycle({chainId,engine:address as Address,fork:values.fork,executeLocal:values['execute-local'],withdrawalsPending:values['withdrawals-pending'],findings}),null,2))}
catch(error){console.error(error instanceof Error ? error.message : error);process.exitCode=1}
