import { readFileSync, readdirSync } from 'node:fs'
import { resolve, relative, join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

// Parse emitted JS so erased type-only imports do not create false bundle edges.
function imports(source: string, file = 'module.ts'): string[] {
  const js = ts.transpileModule(source, { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  const ast = ts.createSourceFile('module.js', js, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const result: string[] = []
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) result.push(node.moduleSpecifier.text)
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const arg = node.arguments[0]
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) result.push(arg.text)
      else throw Error(`Nonliteral module dependency in ${file}; add an explicit auditable import`)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return result
}
const forbidden = (path: string) => /(^|\/)(evals|tests?|__tests__|__mocks__|scripts)(\/|$)|(^|\/)demo\/|(^|\/)local-review\/database(?:\.|$)|(^|\/)[^/]*fixtures?(?:[./-]|$)|\.(test|spec)\.|(^|\/)(?:@embedded-postgres\/|embedded-postgres(?:\/|$)|vitest(?:\/|$)|@electric-sql\/pglite(?:\/|$))/.test(path)
function walk(roots: string[], dependencies: (file: string) => string[]) {
  const seen = new Set<string>(), violations: string[] = []
  const visit = (file: string, chain: string[]) => {
    if (forbidden(file)) { violations.push([...chain, file].join(' -> ')); return }
    if (seen.has(file)) return
    seen.add(file)
    for (const next of dependencies(file)) visit(next, [...chain, file])
  }
  roots.forEach(file => visit(file, []))
  return violations
}
it('keeps every agentic app module transitively free of test/demo infrastructure', () => {
  const root = process.cwd()
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(join(dir, entry.name)) : /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(test|spec)\.|\.d\.ts$/.test(entry.name) ? [join(dir, entry.name)] : [])
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile)
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root)
  const roots = files('app/app/agentic')
  const localFiles = new Set(roots)
  const violations = walk(roots, file => {
    if (!localFiles.has(file) || /\.d\.[cm]?ts$|\.json$/.test(file)) return []
    return imports(readFileSync(file, 'utf8'), file).map(specifier => {
      if (forbidden(specifier)) return specifier
      const resolved = ts.resolveModuleName(specifier, resolve(file), options, ts.sys).resolvedModule
      if (!resolved) {
        if (specifier.startsWith('.') || specifier.startsWith('@/')) throw Error(`Unresolved dependency: ${file} -> ${specifier}`)
        return specifier // External package / Node builtin.
      }
      if (resolved.isExternalLibraryImport) return specifier
      const local = relative(root, resolved.resolvedFileName).replaceAll('\\', '/')
      if (local.startsWith('../')) throw Error(`Dependency outside worktree: ${file} -> ${specifier}`)
      localFiles.add(local)
      return local
    })
  })
  expect(violations).toEqual([])
})
it('follows aliases, re-exports, dynamic imports and require through cycles', () => {
  const graph: Record<string, string[]> = {
    page: ['@/barrel'], '@/barrel': ['helper'], helper: ['@/barrel', 'embedded-postgres'],
  }
  expect(walk(['page'], f => graph[f] ?? [])).toEqual(['page -> @/barrel -> helper -> embedded-postgres'])
  expect(imports("export { x } from '@/barrel'; import('./lazy'); require(`./runtime`); import type { T } from './types'"))
    .toEqual(['@/barrel', './lazy', './runtime'])
  expect(() => imports('import(variable)')).toThrow('Nonliteral')
})
it.each(['embedded-postgres', '@embedded-postgres/linux-x64', 'lib/agentic/demo/runtime.ts', '@/evals/agentic/launch/fixtures', 'lib/agentic/onboarding/fixtures.ts', 'lib/x.test.ts', 'tests/helper.ts', 'scripts/helper.ts', 'lib/agentic/local-review/database.ts', 'vitest', '@electric-sql/pglite'])('rejects test-only dependency %s', file => {
  expect(walk(['page'], () => [file])[0]).toContain(file)
})
