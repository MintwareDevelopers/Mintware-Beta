import {spawnSync} from 'node:child_process'
const result=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','lib/agentic/appraisal/appraisal.test.ts'],{encoding:'utf8',env:{...process.env,BASE_SEPOLIA_RPC_URL:'',BASE_RPC_URL:'',AGENTIC_MONITOR_TENANT_ID:''}})
console.log(result.stdout);console.error(result.stderr);process.exitCode=result.status??1
