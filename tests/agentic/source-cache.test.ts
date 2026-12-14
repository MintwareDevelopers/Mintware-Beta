import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { readSourceFile, verifySourceBytes, SourceCacheMissing, sourceEntries, readCacheEntry } from '../../lib/agentic/source-cache'
it('rejects changed bytes and length without revealing document text', () => {
  const bytes = Buffer.from('synthetic development document')
  const entry = { id: 'dev', byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  expect(verifySourceBytes(bytes, entry)).toBe(bytes)
  expect(() => verifySourceBytes(Buffer.from('changed'), entry)).toThrow('source_cache_hash_mismatch:dev')
  expect(() => verifySourceBytes(bytes, { ...entry, byteLength: bytes.length + 1 })).toThrow('source_cache_hash_mismatch:dev')
})
it('gives an actionable missing-cache error without fetching', () => {
  expect(new SourceCacheMissing('dev').message).toContain('SKIP: source cache missing: dev')
  expect(new SourceCacheMissing('dev').message).toContain('fetch-sources.mjs')
})
it('pins every moved file and excludes text from normalized-document recipes', () => {
  expect(new Set(sourceEntries.map(e => e.id)).size).toBe(sourceEntries.length)
  for (const entry of sourceEntries) {
    expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(entry.byteLength).toBeGreaterThan(0)
    expect(entry.url).toMatch(/^https:\/\//)
    if (entry.recipe?.kind === 'extract') {
      expect(entry.recipe.meta).not.toHaveProperty('sections')
      expect(entry.recipe.meta).not.toHaveProperty('rows')
    }
  }
})
it('leaves synthetic repository fixtures readable through the same loader', async () => {
  const source = JSON.parse(await readSourceFile('evals/agentic/dossier/sources/injected.json', 'utf8'))
  expect(source.sourceId).toBe('injected')
})

it('actually skips a missing capture, reads pinned bytes, and refuses corrupted cached bytes', async () => {
  const { mkdir, mkdtemp, writeFile, rm } = await import('node:fs/promises')
  await mkdir(tmpdir(), { recursive: true })
  const directory = await mkdtemp(join(tmpdir(), 't43-source-cache-'))
  const bytes = Buffer.from('Synthetic cache boundary case')
  const entry = { id: 'fixture.txt', byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  try {
    await expect(readCacheEntry(entry, directory)).rejects.toBeInstanceOf(SourceCacheMissing)
    await writeFile(`${directory}/fixture.txt`, bytes)
    expect(await readCacheEntry(entry, directory)).toEqual(bytes)
    await writeFile(`${directory}/fixture.txt`, Buffer.from('Changed cache boundary value'))
    await expect(readCacheEntry(entry, directory)).rejects.toThrow('source_cache_hash_mismatch')
    await expect(readCacheEntry({ ...entry, id: '../escape' }, directory)).rejects.toThrow('invalid_source_cache_id')
  } finally { await rm(directory, { recursive: true, force: true }) }
})
