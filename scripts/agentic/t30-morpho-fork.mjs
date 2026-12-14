#!/usr/bin/env node
import { spawn } from 'node:child_process'
if (process.argv.length !== 2) throw Error('No arguments accepted; broadcasting is forbidden')
const child = spawn(process.execPath,['node_modules/vitest/vitest.mjs','run','lib/agentic/credit/fork.test.ts','--no-file-parallelism','--reporter=verbose'],{
 stdio:'inherit',env:{...process.env,AGENTIC_CREDIT_FORK:'true',BASE_SEPOLIA_RPC_URL:'https://base-sepolia-rpc.publicnode.com',BASE_RPC_URL:'https://base-rpc.publicnode.com'},
})
child.on('error',e=>{console.error(e);process.exitCode=1})
child.on('exit',code=>{process.exitCode=code??1})
