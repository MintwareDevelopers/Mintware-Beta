import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { writeEvidence } from './evidence'
vi.mock('node:fs/promises', () => ({ mkdir: vi.fn(), writeFile: vi.fn() }))
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

it('writes changing fork evidence only to scratch by default', async () => {
  vi.stubEnv('AGENTIC_WRITE_EVIDENCE', '')
  const path = await writeEvidence('evals/agentic/ops/proof.json', '{"block":123}\n')
  expect(path).toBe('tmp/agentic-evidence/evals/agentic/ops/proof.json')
  expect(writeFile).toHaveBeenCalledWith(path, '{"block":123}\n')
  expect(mkdir).toHaveBeenCalledWith('tmp/agentic-evidence/evals/agentic/ops', { recursive: true })
})
it('requires the exact opt-in to replace committed evidence', async () => {
  vi.stubEnv('AGENTIC_WRITE_EVIDENCE', 'true')
  expect(await writeEvidence('docs/agentic/proof.md', 'proof')).toMatch(/^tmp\//)
  vi.stubEnv('AGENTIC_WRITE_EVIDENCE', '1')
  expect(await writeEvidence('docs/agentic/proof.md', 'proof')).toBe('docs/agentic/proof.md')
  expect(writeFile).toHaveBeenLastCalledWith('docs/agentic/proof.md', 'proof')
})
it('refuses paths outside evidence roots', async () => {
  await expect(writeEvidence('../proof.json', '{}')).rejects.toThrow('invalid_evidence_path')
  await expect(writeEvidence('docs/../proof.json', '{}')).rejects.toThrow('invalid_evidence_path')
  expect(writeFile).not.toHaveBeenCalled()
})
