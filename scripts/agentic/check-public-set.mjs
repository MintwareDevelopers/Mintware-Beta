#!/usr/bin/env node
import { readFileSync, existsSync, lstatSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, relative, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import ts from 'typescript'

export const privatePattern = /^(?:docs\/agentic\/(?:PLAN\.md|TRACKER\.md|tickets\/|audit\/|map\/|issuer-pack\/|T\d+[-.]|.*-validation\.json$|.*baseline.*\.json$|main-context-updates\.md|public-paths\.txt)|docs\/product\/|docs\/developers\/2026-12-|audit-context\/|output\/|tmp\/|\.claude\/|CLAUDE\.md)|(?:^|\/)(?:held[-_]?out|answer[-_]?keys?)(?:[/._-]|$)|(?:^|\/)(?:golden|martelinvest-key)\.json$|fee[-_]?design|^docs\/agentic\/earn-fee\.md$/i
export function globRegex(glob) {
  return new RegExp('^' + glob.split(/(\*\*\/|\*\*|\*|\?)/).map(s => s === '**/' ? '(?:.*/)?' : s === '**' ? '.*' : s === '*' ? '[^/]*' : s === '?' ? '[^/]' : s.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('') + '$')
}
export function imports(source, file) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const found = []
  function walk(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text)
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && ['require', 'tsImport'].includes(node.expression.text)) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) found.push(node.arguments[0].text)
    ts.forEachChild(node, walk)
  }
  walk(ast)
  return found
}
export function resolveImport(spec, file, root) {
  if (!spec.startsWith('.') && !spec.startsWith('@/')) return null
  const base = spec.startsWith('@/') ? resolve(root, spec.slice(2)) : resolve(root, dirname(file), spec)
  const candidates = [base, ...(base.endsWith('.mjs') ? [base.slice(0, -4) + '.mts'] : []), ...['.ts', '.tsx', '.mjs', '.js', '.json', '.d.ts', '/index.ts', '/index.tsx', '/index.js'].map(s => base + s)]
  const target = candidates.find(p => existsSync(p) && lstatSync(p).isFile())
  return target ? relative(root, target) : `UNRESOLVED:${spec}`
}
function containsFullText(value) {
  if (!value || typeof value !== 'object') return false
  for (const [key, child] of Object.entries(value)) {
    if (['sections', 'snapshotTexts'].includes(key) && Array.isArray(child)
      && child.reduce((n, part) => n + (typeof part?.text === 'string' ? part.text.length : 0), 0) > 2000) return true
    if (containsFullText(child)) return true
  }
  return false
}
// Hand-authored adversarial and valuation fixtures, not third-party captures. Exact bytes only.
const firstPartyHtml = new Map([
  ['evals/agentic/dossier/sources/conflicting.html', '8b06fdbe737edd13eb978b6c64beb5d23a8234a769323217148b33e5b8f0dd7d'],
  ['evals/agentic/dossier/sources/injected.html', 'dd64cbd0bd4872159a02e3b0aa4a69ce85015ea0de3d94246d572b6c6f01208d'],
  ['evals/agentic/appraisal/valuation.html', '8057dc528a2902b9277d2568266c56b846ed6b22e127776c3a78bbe2a444571e'],
])
// Exact public Anvil development key, never a path/hash exemption. Other keys fail even in tests.
const anvilKeys = new Set([
  'ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
])
export function hasPrivateKey(source) {
  if (/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(source)) return true
  // A bytes32 hash is not a private key. Detect key-labelled values, signing APIs,
  // CLI arguments and bare key files; support JSON, JS/TS, shell and optional 0x.
  const contexts = [
    /(?:[a-zA-Z0-9_$-]*(?:private[_-]?key|secret[_-]?key|signing[_-]?key)|secret|key)\s*:[^=;\n]{1,120}=\s*["'`](?:0x)?([a-fA-F0-9]{64})(?![a-fA-F0-9])/gi,
    /(?:[a-zA-Z0-9_$-]*(?:private[_-]?key|secret[_-]?key|signing[_-]?key)|privateKeyToAccount|secret|key)["'`\s]*(?:[:=(]|\s)[\s"'`(]*(?:0x)?([a-fA-F0-9]{64})(?![a-fA-F0-9])/gi,
    /--private-key[=\s]+["']?(?:0x)?([a-fA-F0-9]{64})(?![a-fA-F0-9])/gi,
    /^[\s"']*(?:0x)?([a-fA-F0-9]{64})[\s"']*$/g,
  ]
  return contexts.some(pattern => [...source.matchAll(pattern)].some(match => !anvilKeys.has(match[1].toLowerCase())))
}
export function checkPublicSet({ root = process.cwd(), list = 'docs/agentic/public-paths.txt' } = {}) {
  root = realpathSync(resolve(root))
  const patterns = readFileSync(resolve(root, list), 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'))
  const errors = []
  for (const pattern of patterns) if (pattern.startsWith('/') || pattern.split('/').includes('..') || privatePattern.test(pattern.replace(/[?*]/g, ''))) errors.push(`private/unsafe pattern: ${pattern}`)
  const matchers = patterns.map(globRegex)
  const inventory = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const files = [...new Set(inventory)].filter(f => existsSync(resolve(root, f)) && matchers.some(re => re.test(f))).sort()
  for (const pattern of patterns) if (!files.some(f => globRegex(pattern).test(f))) errors.push(`empty pattern: ${pattern}`)
  const selected = new Set(files)
  const consoleSources = resolve(root, 'lib/agentic/console/public-sources.json')
  if (selected.has('lib/agentic/console/public-sources.json')) {
    for (const path of Object.values(JSON.parse(readFileSync(consoleSources, 'utf8')))) {
      if (!selected.has(path)) errors.push(`non-listed console source: ${path}`)
    }
  }
  const manifestFile = resolve(root, 'evals/agentic/sources.manifest.json')
  const snapshots = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')).sources : []
  const hashes = new Set(snapshots.map(s => s.sha256))
  const snapshotPaths = new Set(snapshots.map(s => s.id))
  for (const file of files) {
    const path = resolve(root, file)
    if (privatePattern.test(file)) errors.push(`private file: ${file}`)
    if (lstatSync(path).isSymbolicLink() || !realpathSync(path).startsWith(root + '/')) { errors.push(`symlink/outside root: ${file}`); continue }
    if (lstatSync(path).isDirectory()) {
      const mode = execFileSync('git', ['ls-files', '--stage', '--', file], { cwd: root, encoding: 'utf8' })
      if (!mode.startsWith('160000 ')) errors.push(`non-submodule directory: ${file}`)
      continue
    }
    const bytes = readFileSync(path), source = bytes.toString('utf8')
    let fullText = false
    if (/\.jsonl?$/.test(file) && !file.endsWith('sources.manifest.json')) {
      try { fullText = (file.endsWith('.jsonl') ? source.trim().split('\n') : [source]).some(line => containsFullText(JSON.parse(line))) } catch { /* source syntax is checked by its consumer */ }
    }
    const ownHtml = firstPartyHtml.get(file) === createHash('sha256').update(bytes).digest('hex')
    if (snapshotPaths.has(file) || hashes.has(createHash('sha256').update(bytes).digest('hex')) || (/\.(html?|pdf)$/i.test(file) && !ownHtml)
      || fullText || (!ownHtml && /^(?:<!doctype html|<html|%PDF-)/i.test(source.trimStart()))) errors.push(`third-party snapshot/full text: ${file}`)
    // Location only: never print matched credential values, including rejected key material.
    if (hasPrivateKey(source) || /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16})\b|(?:postgres(?:ql)?:\/\/)[^\s:'"]+:[^\s$'"<>]+@(?!(?:127\.0\.0\.1|localhost)[:/]|[^/\s'"]+\.test[:/])/m.test(source)) errors.push(`secret pattern: ${file}`)
    if (/\.(?:[cm]?[jt]sx?)$/.test(file)) for (const spec of imports(source, file)) {
      const target = resolveImport(spec, file, root)
      if (target && !selected.has(target)) errors.push(`non-listed import: ${file} -> ${target}`)
    }
  }
  return { files, errors }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkPublicSet({ list: process.argv[2] ?? 'docs/agentic/public-paths.txt' })
  if (result.errors.length) { console.error(result.errors.join('\n')); process.exitCode = 1 }
  else console.log(`Public set PASS: ${result.files.length} files; private paths, snapshots, secret signatures and local imports checked.`)
}
