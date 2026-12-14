#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'
if(process.argv.slice(2).some(arg=>arg!=='--fixture'))throw Error('Only fixture mode is supported')
globalThis.fetch=async()=>{throw Error('network_forbidden_in_offline_eval')}
const {evaluate}=await tsImport('../evals/agentic/journey/evaluate.ts',import.meta.url)
const report=await evaluate();console.log(JSON.stringify(report,null,2));if(report.passed!==report.cases)process.exitCode=1
