import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

it('CLI exits nonzero on failure despite the embedded Postgres exit hook', async () => {
  // Missing RPC fails before any fork or database starts; this checks the actual child exit status.
  await expect(
    promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/agentic-demo.ts'], {
      env: { ...process.env, BASE_RPC_URL: '' },
      timeout: 20000,
    }),
  ).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('BASE_RPC_URL is required') })
}, 25000)
