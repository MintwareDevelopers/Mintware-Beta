import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, chmod, symlink, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

it('runs bundled configs/ABIs with a read-only deployment and a non-repo cwd', async () => {
  // Use the bundler already pinned by tsx; do not download tooling during tests.
  const require = createRequire(import.meta.url)
  const {build} = createRequire(require.resolve('tsx/package.json'))('esbuild')
  const root = await mkdtemp(join(tmpdir(),'t51-bundle-'))
  const deployment = join(root,'deployment'), cwd=join(root,'elsewhere'), scratch=join(root,'scratch')
  const bundle=join(deployment,'runner.cjs')
  try {
    await Promise.all([mkdir(deployment),mkdir(cwd),mkdir(scratch)])
    const built = await build({entryPoints:[resolve('lib/agentic/supervisor/bundled-runtime.fixture.ts')],
      bundle:true,platform:'node',format:'cjs',packages:'external',outfile:bundle,metafile:true,logLevel:'silent'})
    const inputs = Object.keys(built.metafile.inputs)
    for (const config of ['appraisal-policy','ops-policy','operations'])
      expect(inputs).toContain(`config/agentic/${config}.json`)
    expect(inputs).toContain('lib/web3/artifacts/marketEngine.ts')
    // Every reachable filesystem module is reviewed below. New runtime filesystem
    // dependencies fail this test until their serverless reachability is audited.
    const filesystemModules = []
    for (const file of inputs.filter(f=>f.endsWith('.ts') && !f.endsWith('.fixture.ts'))) {
      if (/from ['"](?:node:)?fs(?:\/promises)?['"]/.test(await readFile(file,'utf8'))) filesystemModules.push(file)
    }
    expect(filesystemModules.sort()).toEqual([
      'lib/agentic/appraisal/cycle.ts', // reportFile only; never passed by cron
      'lib/agentic/local-review/session.ts', // development + localhost gated, not cron
      'lib/agentic/ops/store.ts', // absolute invocation scratch; runtime enforced above
      'lib/agentic/servicing/scan.ts', // hosted scanCache; no cacheFile
      'lib/agentic/sources.ts', // file helpers not called by serverless
      'lib/agentic/supervisor/run.ts', // local cursor branch only
      'lib/agentic/supervisor/serverless.ts', // os.tmpdir mkdtemp / cleanup
      'lib/agentic/supervisor/weekly.ts', // local file reader only; hosted uses rows
    ].sort())
    await symlink(resolve('node_modules'),join(deployment,'node_modules'),'dir')
    await chmod(bundle,0o444); await chmod(deployment,0o555)
    const {stdout} = await promisify(execFile)(process.execPath,['-e',
      `require(${JSON.stringify(bundle)}).verify().then(()=>console.log('bundled-runtime:ok'))`],
      {cwd,env:{PATH:process.env.PATH,NODE_ENV:'test',T51_SCRATCH:scratch},timeout:30000})
    expect(stdout.trim()).toBe('bundled-runtime:ok')
  } finally {
    await chmod(deployment,0o755).catch(()=>{}); await rm(root,{recursive:true,force:true})
  }
},60000)
