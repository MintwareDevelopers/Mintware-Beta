import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { isAddress } from 'viem'
import { cycle } from '../lib/agentic/cardops/cycle'
import { ContextSchema } from '../lib/agentic/cardops/state'
import { fixtureContext } from '../evals/agentic/cardops/fixtures'
// Strict parser deliberately rejects --broadcast, arbitrary keys and model output.
const {values}=parseArgs({options:{gateway:{type:'string'},vault:{type:'string'},fork:{type:'string'},'execute-local':{type:'boolean'},fixture:{type:'string'}}})
const [id,gateway,...extra]=values.gateway?.split(':')??[]
if(!id||!/^\d+$/.test(id)||!isAddress(gateway)||extra.length||!values.vault||!isAddress(values.vault))throw Error('--gateway <chainId:address> --vault <address> required')
const context=ContextSchema.parse(values.fixture?JSON.parse(await readFile(values.fixture,'utf8')):fixtureContext)
try{console.log(JSON.stringify(await cycle({chainId:Number(id),gateway,vault:values.vault,context,fork:values.fork,executeLocal:values['execute-local']}),null,2))}
catch(e){console.error(String(e));process.exitCode=1}
