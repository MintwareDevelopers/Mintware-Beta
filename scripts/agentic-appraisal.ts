import { parseArgs } from 'node:util'
import { isAddress } from 'viem'
import { cycle } from '../lib/agentic/appraisal/cycle'
const {values}=parseArgs({options:{engine:{type:'string'},report:{type:'string'},fork:{type:'string'}}})
const [id,engine]=values.engine?.split(':')??[]
if(!id||!/^\d+$/.test(id)||!isAddress(engine))throw Error('--engine <chainId:address> required')
try{console.log(JSON.stringify(await cycle({chainId:Number(id),engine,reportFile:values.report,fork:values.fork}),null,2))}
catch(error){console.error(String(error));process.exitCode=1}
