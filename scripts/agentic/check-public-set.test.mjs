import { it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { checkPublicSet } from './check-public-set.mjs'
function fixture(files, patterns) {
  mkdirSync(tmpdir(), { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'public-set-test-'))
  execFileSync('git', ['init', '-q', root])
  for (const [file, text] of Object.entries({ ...files, 'paths.txt': patterns.join('\n') })) {
    mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), text)
  }
  try { return checkPublicSet({ root, list: 'paths.txt' }) } finally { rmSync(root, { recursive: true, force: true }) }
}
it('rejects broad globs that expand to private documents, including empty private patterns', () => {
  expect(fixture({ 'docs/agentic/tickets/T99.md': 'private' }, ['docs/**']).errors).toContain('private file: docs/agentic/tickets/T99.md')
  expect(fixture({}, ['tmp/**']).errors.some(e => e.startsWith('private/unsafe'))).toBe(true)
})
it('detects raw and copied full-text snapshots', () => {
  expect(fixture({ 'capture.pdf': '%PDF' }, ['capture.pdf']).errors[0]).toContain('snapshot')
  expect(fixture({ 'copy.json': JSON.stringify({ sections: [{ text: 'x'.repeat(2001) }] }) }, ['copy.json']).errors[0]).toContain('snapshot')
})
it('reports only a secret location, never its value', () => {
  const secret = 'sk_live_' + 'a'.repeat(24)
  const result = fixture({ 'leak.ts': `export const token = '${secret}'` }, ['leak.ts'])
  expect(result.errors).toEqual(['secret pattern: leak.ts']); expect(JSON.stringify(result.errors)).not.toContain(secret)
})
it('checks imports, reexports, require and literal dynamic imports and accepts their closed set', () => {
  for (const statement of ["import './dep'", "export * from './dep'", "require('./dep')", "import('./dep')"]) {
    const files = { 'main.ts': statement, 'dep.ts': 'export const ok = true' }
    expect(fixture(files, ['main.ts']).errors).toEqual(['non-listed import: main.ts -> dep.ts'])
    expect(fixture(files, ['main.ts', 'dep.ts']).errors).toEqual([])
  }
})
it.each(['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED '])('refuses every %sPEM private key, including the old fixture path', prefix => {
  const pem = '-----BEGIN ' + prefix + 'PRIVATE KEY-----\nsynthetic\n-----END ' + prefix + 'PRIVATE KEY-----'
  expect(fixture({ 'evals/agentic/appraisal/fixture-key.pem': pem }, ['evals/**']).errors).toEqual(['secret pattern: evals/agentic/appraisal/fixture-key.pem'])
})
it.each([
  key => `export const privateKey = '${key}'`,
  key => JSON.stringify({ privateKey: key }),
  key => `const privateKey: Hex = '${key}'`,
  key => `DEPLOYER_PRIVATE_KEY="${key}"`,
  key => `privateKeyToAccount(\n '${key}')`,
  key => `const key = '${key}'`,
  key => `cast send --private-key ${key}`,
  key => key,
])('rejects non-Anvil hex private keys without leaking values', source => {
  for (const prefix of ['', '0x']) {
    const key = prefix + 'ab'.repeat(32)
    const result = fixture({ 'key.txt': source(key) }, ['key.txt'])
    expect(result.errors).toEqual(['secret pattern: key.txt'])
    expect(JSON.stringify(result.errors)).not.toContain(key)
  }
})
it('keeps bytes32 hashes and the exact Anvil development key usable', () => {
  const hash = '0x' + 'ab'.repeat(32)
  expect(fixture({ 'hash.json': JSON.stringify({ reportHash: hash, blockHash: hash }) }, ['hash.json']).errors).toEqual([])
  const key = '0x' + 'ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
  expect(fixture({ 'key.txt': `privateKey = '${key}'` }, ['key.txt']).errors).toEqual([])
})

it('requires console source paths to belong to the expanded public export', () => {
  const source = 'docs/agentic/tickets/T99.md'
  expect(fixture({ 'lib/agentic/console/public-sources.json': JSON.stringify({ drill: source }) },
    ['lib/agentic/console/public-sources.json']).errors).toEqual([`non-listed console source: ${source}`])
  expect(fixture({ 'lib/agentic/console/public-sources.json': JSON.stringify({ record: 'record.json' }), 'record.json': '{}' },
    ['lib/agentic/console/public-sources.json', 'record.json']).errors).toEqual([])
})
