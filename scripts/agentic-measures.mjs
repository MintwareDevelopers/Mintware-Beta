import { spawnSync } from 'node:child_process'
const result = spawnSync(process.execPath,
  ['--import', 'tsx', 'scripts/agentic-measures-cli.ts', ...process.argv.slice(2)], {stdio: 'inherit'})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
