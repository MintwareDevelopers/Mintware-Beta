import { it, expect } from 'vitest'
import { globSync, readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import ts from 'typescript'
it('keeps Node-only source intake and validation out of every agentic client module', () => {
  const entries = [...globSync('app/app/agentic/**/*.tsx')].filter(file => /^['"]use client['"]/.test(readFileSync(file, 'utf8')))
  const visited = new Set<string>()
  function walk(file: string, chain: string[]) {
    if (visited.has(file)) return
    visited.add(file)
    const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    for (const node of ast.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue
      if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue
      if (ts.isImportDeclaration(node) && (node.importClause?.isTypeOnly || node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) && !node.importClause.name && node.importClause.namedBindings.elements.every(e => e.isTypeOnly))) continue
      if (ts.isExportDeclaration(node) && node.isTypeOnly) continue
      const spec = node.moduleSpecifier.text
      expect(spec, [...chain, file, spec].join(' -> ')).not.toMatch(/^node:/)
      if (!spec.startsWith('.') && !spec.startsWith('@/')) continue
      const base = spec.startsWith('@/') ? resolve(spec.slice(2)) : resolve(dirname(file), spec)
      const target = [base + '.ts', base + '.tsx', base + '/index.ts'].find(existsSync)
      if (target) walk(target, [...chain, file])
    }
  }
  for (const entry of entries) walk(resolve(entry), [])
  expect(entries.length).toBeGreaterThan(5)
})
