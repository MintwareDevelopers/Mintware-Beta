import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { runDemo } from './run'
import { ForkUnavailable } from './runtime'

// T10 smoke is the ticket's real PAXG Base-mainnet fork. T5.1 remains the separate
// Base Sepolia e2e regression gated by BASE_SEPOLIA_RPC_URL. Both send only locally.
it.skipIf(!process.env.BASE_RPC_URL)(
  'full PAXG demo twice, with reports and teardown',
  async (context) => {
    for (let i = 0; i < 2; i++) {
      const out = `tmp/agentic-demo/smoke-${Date.now()}-${i}`
      try {
        const report = await runDemo(process.env.BASE_RPC_URL!, out)
        expect(report.status).toBe('passed')
        expect(report.anvilStopped).toBe(true)
        const pid = (report.fork as { pid: number }).pid
        expect(() => process.kill(pid, 0)).toThrow()
        expect(JSON.parse(await readFile(`${out}/report.json`, 'utf8')).status).toBe('passed')
        expect(await readFile(`${out}/report.md`, 'utf8')).toContain('What this does not prove')
      } catch (error) {
        const postgresSandbox =
          error instanceof Error &&
          /Embedded Postgres unavailable/.test(error.message) &&
          /could not create shared memory segment: Operation not permitted/.test(error.message)
        if (!(error instanceof ForkUnavailable) && !postgresSandbox) throw error
        console.warn((error as Error).message)
        context.skip(`not run in sandbox: ${(error as Error).message}`)
        return
      }
    }
  },
  600000,
)
