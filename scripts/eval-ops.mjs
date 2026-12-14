import {tsImport} from 'tsx/esm/api'
globalThis.fetch=async()=>{throw Error('offline_only')}
const {evaluate}=await tsImport('../evals/agentic/ops/run.ts',import.meta.url)
const report=evaluate();console.log(JSON.stringify(report,null,2));if(report.passed!==report.total)process.exitCode=1
// Execution-boundary cases exercise actual cycle/store APIs with offline transports.
const {spawnSync}=await import('node:child_process')
const boundary=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','lib/agentic/ops/ops.test.ts'],{encoding:'utf8',env:{...process.env,BASE_RPC_URL:'',BASE_SEPOLIA_RPC_URL:''}})
console.log(boundary.stdout);if(boundary.status!==0){console.error(boundary.stderr);process.exitCode=1}
