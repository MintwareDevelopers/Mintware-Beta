#!/usr/bin/env node
import { spawn } from 'node:child_process'
if(process.argv.length!==2) throw Error('No arguments accepted')
const child=spawn(process.execPath,['node_modules/vitest/vitest.mjs','run','lib/agentic/credit/credit.test.ts','lib/agentic/credit/state.test.ts','--no-file-parallelism'],{stdio:'inherit'})
child.on('error',e=>{console.error(e);process.exitCode=1})
child.on('exit',code=>{process.exitCode=code??1})
