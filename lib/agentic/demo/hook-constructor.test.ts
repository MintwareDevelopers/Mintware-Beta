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
    // Unstaged deletions remain in git's index until the cleanup is committed.
    .filter(path => existsSync(path))
    .map(async path => ({ path, source: await readFile(path, 'utf8') })))
  // Archive proof.ts only checks historical receipts, and preparedActions.ts holds a
  // review-only ABI subset (postAppraisal); neither constructs a hook.
  const nonDeploying = ['config/rwa-archive/proof.ts', 'lib/web3/artifacts/preparedActions.ts', 'lib/agentic/appraisal/signature.ts']
  const references = sources.filter(({ path, source }) =>
    source.includes(hook) && !nonDeploying.includes(path) && !path.startsWith('components/docs/'))
  expect(references.map(({ path }) => path).sort()).toEqual(callers)

  const output = await mkdtemp(join(tmpdir(), 'hook-constructor-'))
  try {
    try {
      await exec('bash', ['-c',
        'export PATH="$HOME/.foundry/bin:$PATH"; forge build --offline --out "$1/out" --cache-path "$1/cache" "$2" > "$1/forge.txt" 2>&1',
        'hook-constructor', output, `contracts-v4/src/rwa/${hook}.sol`,
      ], { timeout: 180000, maxBuffer: 8 * 1024 * 1024 })
    } catch (error) {
      throw new Error(await readFile(join(output, 'forge.txt'), 'utf8'), { cause: error })
    }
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
        expect(constructor.inputs.map(input => input.name)).toEqual(['poolManager_', 'owner_', 'guardian_', 'config_'])
      }
    }
  } finally { await rm(output, { recursive: true, force: true }) }
}, 240000)
