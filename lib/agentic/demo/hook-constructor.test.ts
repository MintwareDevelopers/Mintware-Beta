import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { promisify } from 'node:util'
import ts from 'typescript'
import { expect, it } from 'vitest'
import type { Abi } from 'viem'

const exec = promisify(execFile)
const hook = 'MintwareRwaAppraisalHook'
// Inventory is deliberately closed: a new TS hook caller must be covered here too.
const callers = ['lib/agentic/demo/martelinvest-evm.ts']

it('matches every TS hook deploy helper to the freshly compiled constructor ABI without a fork', async context => {
  const forge = `${homedir()}/.foundry/bin/forge`
  if (!existsSync(forge)) {
    const reason = 'SKIP: Forge absent; hook constructor ABI guard not run'
    console.warn(reason)
    context.skip(reason)
    return
  }
  const { stdout: tracked } = await exec('git', ['ls-files', '-z'])
  const sources = await Promise.all(tracked.split('\0')
    .filter(path => /\.[cm]?tsx?$/.test(path) && path !== 'lib/agentic/demo/hook-constructor.test.ts')
    .map(async path => ({ path, source: await readFile(path, 'utf8') })))
  // Archive proof.ts only checks historical receipts, and preparedActions.ts holds a
  // review-only ABI subset (postAppraisal); neither constructs a hook.
  const nonDeploying = ['config/rwa-archive/proof.ts', 'lib/web3/artifacts/preparedActions.ts']
  const references = sources.filter(({ path, source }) =>
    source.includes(hook) && !nonDeploying.includes(path) && !path.startsWith('components/docs/'))
  expect(references.map(({ path }) => path).sort()).toEqual(callers)

  const output = await mkdtemp(join(tmpdir(), 'hook-constructor-'))
  try {
    await exec(forge, [
      'build', '--offline', '--out', join(output, 'out'), '--cache-path', join(output, 'cache'), `contracts-v4/src/rwa/${hook}.sol`,
    ], { timeout: 180000, maxBuffer: 8 * 1024 * 1024 })
    const artifact = JSON.parse(await readFile(join(output, 'out', `${hook}.sol/${hook}.json`), 'utf8'))
    const constructor = artifact.abi.find((entry: { type: string }) => entry.type === 'constructor') as Extract<Abi[number], { type: 'constructor' }>
    expect(constructor).toBeDefined()

    for (const { path, source } of references) {
      const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
      const args: ts.ArrayLiteralExpression[] = []
      function visit(node: ts.Node) {
        if (ts.isCallExpression(node) && node.expression.getText(file) === 'encodeDeployData') {
          const options = node.arguments[0]
          if (options && ts.isObjectLiteralExpression(options)) {
            const abi = options.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(file) === 'abi')
            if (abi && ts.isPropertyAssignment(abi) && abi.initializer.getText(file) === 'hookArtifact.abi') {
              const values = options.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(file) === 'args')
              if (!values || !ts.isPropertyAssignment(values) || !ts.isArrayLiteralExpression(values.initializer))
                throw Error(`${path}: cover the new hook argument expression in this guard`)
              args.push(values.initializer)
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(file)
      expect(args, `${path}: hook deploy helper must be inspected`).toHaveLength(1)
      for (const values of args) {
        expect(values.elements.some(ts.isSpreadElement), path).toBe(false)
        expect(values.elements.length, `${path}: constructor ABI drift`).toBe(constructor.inputs.length)
        expect(values.elements[5].getText(file), 'appraisal mode').toBe('0')
        expect(values.elements[6].getText(file), 'no liquid mark').toBe('zeroAddress')
      }
    }
  } finally { await rm(output, { recursive: true, force: true }) }
}, 240000)
