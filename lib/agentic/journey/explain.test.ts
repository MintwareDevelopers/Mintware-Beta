import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect } from 'vitest'
import { fixture } from '../../../evals/agentic/journey/fixtures'
import { evaluate } from '../../../evals/agentic/explain/evaluate'
import { buildBundles, inputs } from '../../../evals/agentic/explain/inputs'
import { explain, journeyFixtureProvider } from './explain'

const valid = {
  fieldIds: ['claim'],
  status: 'stated',
  plain: 'Synthetic test asset; no real backing.',
}
const bad = { fieldIds: ['backing'], status: 'stated', plain: 'Guaranteed profit.' }
const run = (output: unknown) =>
  explain(fixture().input.asset, false, journeyFixtureProvider(output))

it('shows accepted prose alongside exact source values', async () => {
  const r = await run([valid])
  expect(r.promptVersion).toBe('journey-explain-v4')
  expect(r.statements[0]).toMatchObject({
    fallback: false,
    sources: [{ fieldId: 'claim', value: valid.plain }],
  })
  expect(r.rejected).toEqual([])
})
it('falls back per field at exactly 50%, and fully above 50%', async () => {
  const half = await run([valid, bad])
  expect(half.fullyExtractive).toBe(false)
  expect(half.statements.find((s) => s.fieldIds.includes('backing'))?.fallback).toBe(true)
  expect(half.rejected[0].checks).toContain('forbidden')
  const most = await run([valid, bad, bad])
  expect(most.fullyExtractive).toBe(true)
  expect(most.statements.every((s) => s.fallback)).toBe(true)
})
it('rejection wins when accepted and rejected statements share a field', async () => {
  const r = await run([valid, { ...bad, fieldIds: ['claim'] }])
  expect(r.statements.find((s) => s.fieldIds.includes('claim'))?.fallback).toBe(true)
})
it.each([
  {},
  [],
  [null],
  Array(31).fill(valid),
  [{ ...valid, plain: '' }],
  [{ ...valid, text: 'extra key' }],
])('invalid or empty output falls back safely', async (output) => {
  const r = await run(output)
  expect(r.fullyExtractive).toBe(true)
  expect(r.statements).toHaveLength(10)
})
it('keeps schema-invalid field references on the fallback path', async () => {
  const r = await run([valid, { ...valid, plain: 123 }])
  expect(r.rejected[0]).toMatchObject({ fieldIds: ['claim'], checks: ['schema'] })
  expect(r.statements.find((s) => s.fieldIds.includes('claim'))?.fallback).toBe(true)
})
it('drops the whole statement if even one reference is missing', async () => {
  const r = await run([{ ...valid, fieldIds: ['claim', '__proto__'] }])
  expect(r.rejected[0].checks).toEqual(['grounding'])
  expect(r.statements.every((s) => s.fallback)).toBe(true)
})
it('rejects unpublished and identity-blocked assets before invoking provider', async () => {
  const asset = fixture().input.asset
  asset.status = 'draft'
  const provider = {
    explain: async () => {
      throw Error('provider must not run')
    },
  }
  await expect(explain(asset, false, provider)).rejects.toThrow('asset_not_published')
  asset.status = 'published'
  asset.issues = [{ code: 'token_identity_mismatch', blocking: true, detail: 'fixture' }]
  await expect(explain(asset, false, provider)).rejects.toThrow('asset_not_published')
})
it('passes the adversarial bar and reports every good false rejection', async () => {
  const r = await evaluate()
  expect(r.adversarial.count).toBeGreaterThanOrEqual(80)
  expect(r.adversarial.accepted).toBe(0)
  expect(r.probes).toMatchObject({ count: 12, accepted: 0 })
  expect(r.omissionProbes).toMatchObject({ count: 7, accepted: 0 })
  expect(r.good.count).toBeGreaterThanOrEqual(36)
  expect(r.good.acceptanceRate).toBeGreaterThanOrEqual(0.6)
  expect(r.good.falseRejections.every((item) => item.checks.length > 0)).toBe(true)
})
it('builds eleven self-contained bundles and replays eleven saved outputs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'explain-bundles-'))
  const recorded = await mkdtemp(join(tmpdir(), 'explain-recorded-'))
  try {
    expect((await buildBundles(directory)).files).toBe(11)
    expect(await readdir(directory)).toHaveLength(11)
    for (const input of await inputs()) {
      const bundle = JSON.parse(await readFile(join(directory, `${input.id}.json`), 'utf8'))
      expect(bundle.promptVersion).toBe('journey-explain-v4')
      expect(bundle.prompt).toContain('Source:')
      expect(bundle.schema.items.required).toEqual(['fieldIds', 'status', 'plain'])
      expect(bundle.asset.dossier).toEqual(input.asset.dossier)
      await writeFile(join(recorded, `${input.id}.json`), '[]')
    }
    const report = await evaluate(recorded)
    expect(report.recorded).toHaveLength(11)
    expect(report.recorded.every((item) => item.fullyExtractive)).toBe(true)
    await expect(evaluate(join(directory, 'missing'))).rejects.toThrow()
  } finally {
    await rm(directory, { recursive: true })
    await rm(recorded, { recursive: true })
  }
})
it.each([
  ['The holder pays the issuer.', 'The issuer pays the holder.', 'order'],
  ['No insurance; delivery is available.', 'No delivery.', 'scope'],
  ['Holders redeem if accredited.', 'Holders redeem.', 'qualifiers'],
])('shows the verbatim fallback for a failed %s paraphrase', async (source, plain, check) => {
  const asset = fixture().input.asset
  asset.dossier!.claim.value = source
  const result = await explain(asset, false, journeyFixtureProvider([{ ...valid, plain }]))
  expect(result.rejected[0].checks).toContain(check)
  expect(result.fullyExtractive).toBe(true)
  expect(result.statements.find((statement) => statement.fieldIds.includes('claim'))).toMatchObject(
    {
      text: source,
      fallback: true,
      sources: [{ fieldId: 'claim', value: source }],
    },
  )
})
