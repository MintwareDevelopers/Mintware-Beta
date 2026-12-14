import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { afterEach, expect, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runDemo } from './run'
import { database, startFork } from './runtime'
import { replayDossier, launch } from './dossier'
import { deploy, launchFacts } from './evm'
import { story } from './story'
import { chainIds } from '../chains'

vi.mock('./runtime', async (original) => ({
  ...(await original<typeof import('./runtime')>()),
  startFork: vi.fn(),
  database: vi.fn(),
}))
vi.mock('./dossier', () => ({ replayDossier: vi.fn(), launch: vi.fn() }))
vi.mock('./evm', () => ({ deploy: vi.fn(), launchFacts: vi.fn() }))
vi.mock('./story', () => ({ story: vi.fn() }))
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

it.each(['dossier', 'postgres', 'journey'])(
  'stops anvil and closes available storage after %s failure',
  async (stage) => {
    const out = await mkdtemp(join(tmpdir(), 'mw-demo-failure-'))
    const closeFork = vi.fn(async () => {})
    const closeDatabase = vi.fn(async () => {})
    const interrupts = process.listenerCount('SIGINT')
    const terminations = process.listenerCount('SIGTERM')
    vi.stubEnv('AGENTIC_MONITOR_ENABLED', 'true')
    vi.mocked(startFork).mockResolvedValue({
      close: closeFork,
      client: {
        getChainId: async () => chainIds.localFork,
        getBlock: async () => ({ timestamp: 1796914792n }),
      },
    } as unknown as Awaited<ReturnType<typeof startFork>>)
    vi.mocked(replayDossier).mockResolvedValue({
      asset: { tenantId: 'fixture' },
      evidence: { shown: [], coverage: { shown: 0, total: 7 } },
    } as unknown as Awaited<ReturnType<typeof replayDossier>>)
    vi.mocked(launchFacts).mockResolvedValue({} as Awaited<ReturnType<typeof launchFacts>>)
    vi.mocked(launch).mockResolvedValue({} as Awaited<ReturnType<typeof launch>>)
    vi.mocked(database).mockResolvedValue({ close: closeDatabase } as unknown as Awaited<
      ReturnType<typeof database>
    >)
    vi.mocked(deploy).mockResolvedValue({ verification: {} } as Awaited<ReturnType<typeof deploy>>)
    const error = Error(`${stage} failure`)
    if (stage === 'dossier') vi.mocked(replayDossier).mockRejectedValue(error)
    else if (stage === 'postgres') vi.mocked(database).mockRejectedValue(error)
    else vi.mocked(story).mockRejectedValue(error)
    try {
      await expect(runDemo('https://read-only-fork.invalid', out)).rejects.toThrow(
        `${stage} failure`,
      )
      expect(closeFork).toHaveBeenCalledOnce()
      expect(closeDatabase).toHaveBeenCalledTimes(stage === 'journey' ? 1 : 0)
      expect(JSON.parse(await readFile(join(out, 'report.json'), 'utf8'))).toMatchObject({
        status: 'failed',
        anvilStopped: true,
      })
      expect(process.env.AGENTIC_MONITOR_ENABLED).toBe('true')
      expect(process.listenerCount('SIGINT')).toBe(interrupts)
      expect(process.listenerCount('SIGTERM')).toBe(terminations)
    } finally {
      await rm(out, { recursive: true, force: true })
    }
  },
)
