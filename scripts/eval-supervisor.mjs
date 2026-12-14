import {spawnSync} from 'node:child_process'
const result=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','lib/agentic/supervisor/supervisor.test.ts'],{stdio:'inherit',env:{...process.env,BASE_SEPOLIA_RPC_URL:'',BASE_RPC_URL:''}})
process.exitCode=result.status??1
