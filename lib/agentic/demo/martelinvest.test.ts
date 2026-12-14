import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { readSourceFile as readFile } from '../source-cache'
import { beforeAll, expect, vi } from 'vitest'

import {
  replayMartelinvest,
  changedMartelDocument,
  martelPackage,
  standInLabel,
} from './martelinvest'
import { validateLaunch } from '../launch/validate'
import { documentIdentity, missingTokenContractReason } from '../dossier/identity'
import { snapshotText } from '../facts/spans'
import { extractionInput } from '../facts/extract'
import { extractSource, SourceSchema } from '../sources'
import { runMartelinvest } from './martelinvest-run'
let replay: Awaited<ReturnType<typeof replayMartelinvest>>
beforeAll(async () => {
  replay = await replayMartelinvest()
}, 120000)
it('replays real quotes and fixture decisions while real reviewer decisions remain empty', async () => {
  expect(replay.reviewed.flags).toEqual([])
  expect(replay.decisions).toHaveLength(15)
  expect(replay.shown).toHaveLength(15)
  for (const fact of replay.bundle.facts)
    for (const c of fact.citations) {
      expect(
        snapshotText(replay.source).slice(c.span!.start, c.span!.end).replace(/\s+/g, ' ').trim(),
      ).toBe(c.quote.replace(/\s+/g, ' ').trim())
    }
  expect(replay.shown.find((f) => f.type === 'backing_asset')!.text).toContain(
    'We currently own one real property',
  )
  expect(replay.shown.find((f) => f.type === 'holder_right')!.text).toContain(
    'not, for the avoidance of doubt, directly in any property',
  )
  const decisions = JSON.parse(
    await readFile(
      'evals/agentic/facts/recorded/2026-12-11-extraction-real/decisions.json',
      'utf8',
    ),
  )
  expect(decisions.assets.martelinvest).toEqual([])
  expect(replay.decisions.every((d) => d.reason.includes('fixture'))).toBe(true)
})
it('captures both alternative revisions offline without misclassifying common filing text as site chrome', async () => {
  vi.stubGlobal('fetch', () => {
    throw Error('Network forbidden')
  })
  try {
    for (const id of ['martelinvest', 'martelinvest-v1']) {
      const saved = SourceSchema.parse(
        JSON.parse(await readFile(`evals/agentic/dossier/sources/${id}.json`, 'utf8')),
      )
      const extracted = await extractSource(await readFile(`evals/agentic/dossier/sources/${id}.html`), saved, 'html')
      expect(extracted.contentHash).toBe(saved.contentHash)
      expect(extracted.sections).toEqual(saved.sections)
      expect(extracted.rows).toEqual(saved.rows)
      expect(saved.chrome).toEqual([])
    }
    const input = JSON.parse(
      await readFile(
        'evals/agentic/facts/recorded/2026-12-11-extraction-real/inputs/martelinvest.json',
        'utf8',
      ),
    )
    expect(input).toEqual({ assetId: 'martelinvest', ...extractionInput([replay.source], true) })
  } finally {
    vi.unstubAllGlobals()
  }
})
it.each([1, 84532, 46630])(
  'real document identity is unverified and launch refused on chain %s',
  (chainId) => {
    const identity = documentIdentity([replay.source])
    expect(identity).toEqual({
      status: 'unverified',
      address: null,
      reason: missingTokenContractReason,
    })
    const result = validateLaunch(
      {},
      { chainId, identity, token: null, dossier: replay.dossier },
      {} as never,
    )
    expect(result).toMatchObject({ ok: false, reasons: [missingTokenContractReason] })
  },
)
it('validates only a labelled stand-in with secondary-only exits, quarterly age, and no redemption promise', async () => {
  const now = Date.parse(replay.source.fetchedAt) / 1000 + 1
  const launch = martelPackage(replay, `0x${'1'.repeat(40)}`, `0x${'2'.repeat(40)}`, now)
  const p = launch.package
  const facts = {
    chainId: p.chainId,
    block: '1',
    timestamp: now,
    tokens: [p.asset, p.quote].map((t) => ({ ...t, code: true })),
    feeds: [],
    poolManagerCode: true,
    permissions: { checker: p.permissions.allowlistChecker, checkerCode: true },
  }
  expect(validateLaunch(p, launch.asset, facts, now).ok).toBe(true)
  const { explain } = await import('../journey/explain')
  const explanation = await explain(
    launch.asset,
    true,
    {
      explain: async ({ composition }) => ({
        sections: [{ heading: 'Overview', items: composition!.facts.map((f) => f.factId) }],
      }),
    },
    'deposit',
    async () => [],
  )
  expect(explanation.statements.map((s) => s.text).sort()).toEqual(
    replay.shown.map((s) => s.text).sort(),
  )
  expect(launch.reportText).toContain(standInLabel)
  expect(launch.disclosures.join(' ')).toContain('not issuer redemption')
  expect(p.hookConfig.maxAppraisalAge).toBe(100 * 86400)
  expect(
    validateLaunch({ ...p, exitMode: 'documented_redemption' }, launch.asset, facts, now).reasons,
  ).toContain('secondary_only_disclosure_required')
  expect(
    validateLaunch(
      { ...p, hookConfig: { ...p.hookConfig, maxAppraisalAge: 30 * 86400 } },
      launch.asset,
      facts,
      now,
    ).reasons,
  ).toContain('appraisal_age_cadence_mismatch')
}, 90_000) // slow under full-suite load; passes alone in ~5s
it('a real prior snapshot creates a reviewer finding and invalidates all affected fixture decisions', async () => {
  const changed = await changedMartelDocument(
    replay,
    84532,
    '70089821',
    Date.parse(replay.source.fetchedAt) / 1000,
  )
  expect(changed.flags).toHaveLength(replay.decisions.length)
  expect(changed.approvedFactsAfterChange).toBe(0)
  expect(changed.findings[0]).toMatchObject({
    kind: 'documents',
    route: ['reviewer', 'investor_notice'],
  })
}, 120000)
it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  'runs the stand-in round trip exclusively on local anvil',
  async (context) => {
    const result = await runMartelinvest(
      process.env.BASE_SEPOLIA_RPC_URL!,
      `tmp/t13/fork-${Date.now()}`,
    )
    if (result.status === 'not run in sandbox') {
      context.skip(`not run in sandbox: ${result.error}`)
      return
    }
    expect(result.status).toBe('passed')
    expect(result.anvilStopped).toBe(true)
  },
  600000,
)

it('scopes new blind replay to its exported input and fails a missing second run', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { evaluateExtraction } = await import('../../../evals/agentic/facts/extraction')
  const { decisionInputs } = await import('../../../evals/agentic/facts/decisions')
  const dir = await mkdtemp(join(tmpdir(), 'martel-blind-scope-'))
  try {
    for (const name of ['inputs', 'runA', 'runB']) await mkdir(join(dir, name))
    await writeFile(
      join(dir, 'inputs/martelinvest.json'),
      JSON.stringify({ assetId: 'martelinvest' }),
    )
    for (const name of ['runA', 'runB'])
      await writeFile(
        join(dir, name, 'martelinvest.json'),
        JSON.stringify({ facts: replay.bundle.facts }),
      )
    const paths = [join(dir, 'runA'), join(dir, 'runB')] as const
    expect((await decisionInputs(paths)).map((i) => i.id)).toEqual(['martelinvest'])
    const result = await evaluateExtraction(paths)
    expect(result.assets.map((a) => a.id)).toEqual(['martelinvest'])
    expect(result.pass).toBe(true)
    await rm(join(dir, 'runB/martelinvest.json'))
    expect((await evaluateExtraction(paths)).pass).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
