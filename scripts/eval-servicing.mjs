import { spawnSync } from 'node:child_process'
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'lib/agentic/servicing/servicing.test.ts', 'lib/agentic/servicing/intent.test.ts', 'lib/agentic/nav/nav.test.ts', '--no-file-parallelism'], { encoding: 'utf8', env: { ...process.env, BASE_SEPOLIA_RPC_URL: '', BASE_RPC_URL: '' } })
console.log(result.stdout); console.error(result.stderr); process.exitCode = result.status ?? 1
