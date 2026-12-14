import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { expect, it } from 'vitest'
import { recordCorrection, readCandidates } from './corrections'
import { localActor } from '../local-review/session'
import { OpsStore } from '../ops/store'
const value = { suite: 'facts' as const, agent: 'intake' as const, createdAt: '2026-12-13T10:00:00Z', input: { text: 'dev question: does a planned payout establish an existing right?' }, agentOutput: { answer: 'yes' }, correction: { decision: 'reject', reason: 'Future proposal is not a present right.' } }
it('denies agent identities and never writes evals until the explicit accept command; retries are idempotent', async () => {
  const root = await mkdtemp(join(tmpdir(), 't38b-corrections-'))
  try {
    const store = new OpsStore(join(root, 'tmp/agentic-console-corrections'))
    for (const actor of ['agent:intake', `0x${'a'.repeat(40)}`, '', 'reviewer']) await expect(recordCorrection(actor, value, store)).rejects.toThrow('human_reviewer_required')
    expect(await store.entries()).toEqual([])
    const candidate = await recordCorrection(localActor, value, store)
    await recordCorrection(localActor, value, store)
    expect(await readCandidates(store)).toHaveLength(1)
    const path = join(root, 'evals/agentic/facts/reviewer-cases.jsonl')
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    const command = [resolve('node_modules/tsx/dist/cli.mjs'), resolve('scripts/agentic-accept-correction.ts'), '--accept', candidate.id]
    await promisify(execFile)(process.execPath, command, { cwd: root })
    const first = await readFile(path, 'utf8')
    expect(JSON.parse(first)).toEqual(candidate)
    await promisify(execFile)(process.execPath, command, { cwd: root })
    expect(await readFile(path, 'utf8')).toBe(first)
    await expect(promisify(execFile)(process.execPath, command.slice(0, 2), { cwd: root })).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30000)
