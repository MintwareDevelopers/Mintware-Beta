import { loadRedemptionWatches } from '../lib/agentic/redemption/config'
import { loadCreditWatches } from '../lib/agentic/credit/config'
import { readFile } from 'node:fs/promises'
import { LocalCardSchema } from '../lib/agentic/supervisor/adapters'
import { parseArgs } from 'node:util'
import { registry } from '../lib/agentic/supervisor/registry'
import { runOnce, supervisorStore } from '../lib/agentic/supervisor/run'
import { measures } from '../lib/agentic/supervisor/measures'
import { acknowledge, project } from '../lib/agentic/supervisor/inbox'
import { OpsStore, json } from '../lib/agentic/ops/store'
const {values}=parseArgs({options:{refresh:{type:'boolean'},redemptions:{type:'string'},once:{type:'boolean'},loop:{type:'boolean'},report:{type:'boolean'},fork:{type:'string'},'execute-local':{type:'boolean'},ack:{type:'string'},'state-dir':{type:'string'},'local-card':{type:'string'}}})
if([values.once,values.loop,values.report,!!values.ack].filter(Boolean).length!==1)throw Error('choose exactly one: --once, --loop, --report, --ack <id>')
if(values.loop&&process.env.NODE_ENV==='production')throw Error('development_loop_only')
const localCard=values['local-card']?LocalCardSchema.parse(JSON.parse(await readFile(values['local-card'],'utf8'))):undefined
const redemptionWatches=await loadRedemptionWatches(values.redemptions)
const credit=await loadCreditWatches()
const entries=credit.length?registry.map(e=>e.id==='base-engine'?{...e,skills:[...e.skills,{name:'credit' as const,cadenceSecs:60}]}:e):registry
const store=values['state-dir']?new OpsStore(values['state-dir']):supervisorStore()
if(values.ack)await acknowledge(store,values.ack)
else if(values.report){const events=await store.entries();console.log(json({measures:measures(events),inbox:project(events)}))}
else{
 let stopped=false
 process.once('SIGINT',()=>{stopped=true});process.once('SIGTERM',()=>{stopped=true})
 do{console.log(json(await runOnce(entries,{refresh:values.refresh,redemptionWatches,credit,localCard,fork:values.fork,executeLocal:values['execute-local']},{store})));if(values.loop&&!stopped)await new Promise(resolve=>setTimeout(resolve,1000))}while(values.loop&&!stopped)
}
