import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { afterEach, expect, vi } from 'vitest'
const state = vi.hoisted(() => ({ reports: [] as unknown[], catalog: undefined as unknown }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    readdir: async (path: string, ...args: any[]) => path === 'tmp/agentic-demo'
      ? state.reports.map((_, i) => ({ name: String(i), isDirectory: () => true }))
      : (fs.readdir as any)(path, ...args),
    stat: async (path: string) => path.startsWith('tmp/agentic-demo/') ? { mtimeMs: 100 - Number(path.split('/')[2]) } : fs.stat(path),
    readFile: async (path: string, ...args: any[]) => {
      if (path.startsWith('tmp/agentic-demo/')) {
        const value = state.reports[Number(path.split('/')[2])]
        return typeof value === 'string' ? value : JSON.stringify(value)
      }
      if (path === 'docs/agentic/console-onboarding.json' && state.catalog !== undefined) return JSON.stringify(state.catalog)
      return (fs.readFile as any)(path, ...args)
    },
  }
})
vi.mock('../facts/repository', () => ({ createFactRepository: () => ({ queue: async () => { throw Error('No session') } }) }))
import { loadConsole } from './load'
import { fixtureAssets, loadFixture } from '../onboarding/fixtures'
import { buildOnboarding } from '../onboarding/build'
import { readFile } from 'node:fs/promises'
afterEach(() => { state.reports = []; state.catalog = undefined; vi.unstubAllGlobals() })
const passed = {
  localOnly: true, forkBlock: 68622085, modelCostMicrousd: 0, status: 'passed',
  fork: { chainId: 31337 }, anvilStopped: true, postgresStopped: true,
  dossier: { label: 'test data', shown: ['saved fact'] },
  deployment: { engine: `0x${'1'.repeat(40)}`, config: { poolKey: { currency0: `0x${'2'.repeat(40)}`, currency1: `0x${'3'.repeat(40)}` } } }, journey: { status: 'recorded' },
}
it('renders saved T10 evidence without a replay or network call', async () => {
  vi.stubGlobal('fetch', () => { throw Error('Network forbidden') })
  state.reports = [passed]
  const data = await loadConsole('127.0.0.1:3010')
  expect(data.pipeline.find(p => p.source === 'demo-report')?.stage).toBe('Live')
  expect(data.markets.some(m => m.source === 'demo-report')).toBe(true)
  expect((data.evidence.find(e => e.id === 'demo-report')?.value as any).dossier).toEqual(passed.dossier)
})
it.each([
  ['missing', []], ['unrelated T13', [{ localOnly: true, status: 'passed', label: 'T13' }]],
  ['malformed newest JSON', ['{', passed]],
  ['incomplete newest success', [{ ...passed, deployment: undefined }, passed]],
  ['failure before dossier', [{ ...passed, status: 'failed', dossier: undefined }, passed]],
])('does not invent a T10 stage for %s', async (_, reports) => {
  state.reports = reports
  const data = await loadConsole('127.0.0.1:3010')
  expect(data.pipeline.some(p => p.id.includes('T10'))).toBe(false)
  expect(data.markets.some(m => m.source === 'demo-report')).toBe(false)
  expect(data.notices.some(n => n.includes('T10'))).toBe(true)
})
it('keeps the latest failed dossier at Dossier instead of inheriting an older Live stage', async () => {
  state.reports = [{ ...passed, status: 'failed' }, passed]
  const data = await loadConsole('127.0.0.1:3010')
  expect(data.pipeline.find(p => p.source === 'demo-report')?.stage).toBe('Dossier')
  expect(data.markets.some(m => m.source === 'demo-report')).toBe(false)
})
it.each([null, [{ intake: {} }]])('reports invalid saved onboarding data without inferred stages', async catalog => {
  state.catalog = catalog
  const data = await loadConsole('127.0.0.1:3010')
  expect(data.pipeline).toEqual([])
  expect(data.notices.some(n => n.includes('onboarding'))).toBe(true)
})
it('keeps the saved offline onboarding catalog reproducible', async () => {
  vi.stubGlobal('fetch', () => { throw Error('Network forbidden') })
  const catalog = JSON.parse(await readFile('docs/agentic/console-onboarding.json', 'utf8'))
  const expected = []
  for (const asset of fixtureAssets) {
    const { intake, evidence } = await loadFixture(asset)
    expected.push({ intake, sources: evidence.sources, package: await buildOnboarding(intake, evidence) })
  }
  expect(catalog).toEqual(JSON.parse(JSON.stringify(expected)))
})

it('saved local packages still validate with current schemas and fingerprint builders', async () => {
  const { OnboardingStore } = await import('../onboarding/store')
  const { OpsStore } = await import('../ops/store')
  const { OnboardingPackageSchema } = await import('../onboarding/types')
  const { packageFingerprint } = await import('../onboarding/build')
  const events = await new OpsStore('tmp/agentic-onboarding').entries()
  for (const asset of fixtureAssets) {
    if (!events.some(e => e.kind === 'onboarding_package' && e.assetId === asset)) continue
    const { package: p } = await new OnboardingStore().read(asset)
    expect(OnboardingPackageSchema.safeParse(p).success, asset).toBe(true)
    expect(packageFingerprint(p), asset).toBe(p.packageFingerprint)
  }
})
