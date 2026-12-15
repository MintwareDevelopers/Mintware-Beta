import { it, expect } from 'vitest'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, writeFile, symlink, copyFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createPublicClient, http } from 'viem'
import { intake, valueToTick } from './appraisal/report'

// Entire rehearsal is isolated: plain Anvil, no upstream, credentials or dotenv.
it('T60: T45 ephemeral signed valuation + fresh T57 wrapper + owned LP + in-kind exit', async context => {
  if (!existsSync(join(homedir(), '.foundry/bin/anvil')) || !existsSync(join(homedir(), '.foundry/bin/forge'))) {
    const reason = 'SKIP: Foundry absent; T60 local rehearsal not run'
    console.warn(reason)
    context.skip(reason)
    return
  }
  const root = resolve('.')
  const work = await mkdtemp(join(tmpdir(), 'mw-t60-fork-'))
  const env: NodeJS.ProcessEnv = { NODE_ENV:'test', PATH: `${homedir()}/.foundry/bin:${process.env.PATH}`, HOME: homedir() }
  const run = promisify(execFile)
  const anvil = spawn(join(homedir(), '.foundry/bin/anvil'), ['--port', '0', '--chain-id', '31337'], {env, stdio:['ignore','pipe','pipe']})
  try {
    const url = await new Promise<string>((resolveUrl, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(Error('Anvil startup timeout')), 15000)
      anvil.on('error', e => { clearTimeout(timeout); reject(e) })
      anvil.on('exit', code => { clearTimeout(timeout); reject(Error(`Anvil exited ${code}`)) })
      anvil.stdout.on('data', chunk => {
        output += String(chunk)
        const match = output.match(/Listening on (127\.0\.0\.1:\d+)/)
        if (match) { clearTimeout(timeout); resolveUrl(`http://${match[1]}`) }
      })
    })
    const client = createPublicClient({transport:http(url)})
    expect(await client.getChainId()).toBe(31337)
    expect(String(await client.request({method:'web3_clientVersion'}))).toMatch(/anvil/i)
    const signer = join(root,'scripts/agentic/sign-appraisal.mjs')
    const key = join(work,'ephemeral.key')
    const generated = await run(process.execPath,[signer,'keygen','--key',key],{cwd:root,env})
    const publicKey = generated.stdout.slice(generated.stdout.indexOf('-----BEGIN PUBLIC KEY-----'))
    const doc = Buffer.from('T60 synthetic testnet valuation: one wX = one USDC; no real value.')
    await writeFile(join(work,'valuation.txt'),doc)
    await run(process.execPath,[signer,'sign','--key',key,'--doc',join(work,'valuation.txt'),'--value','1000000',
      '--valuer','ephemeral T60 appraiser','--method','synthetic test fixture','--asset','wx-test','--currency','USDC','--date','1040400'],{cwd:root,env})
    const report = JSON.parse(await readFile(join(work,'report.json'),'utf8'))
    const verified = intake(report,doc,publicKey)
    expect(valueToTick(verified.valuePerUnit,6,6,true)).toBe(0)
    expect(() => intake({...report,valuePerUnit:'2000000'},doc,publicKey)).toThrow()
    await copyFile(join(root,'foundry.toml'),join(work,'foundry.toml'))
    await symlink(join(root,'contracts-v4'),join(work,'contracts-v4'))
    const {stdout} = await run('bash',['-c','forge test --match-path "**/DeployWrappedMarket.t.sol" -vv'],{
      cwd:work,env:{...env,T60_LOCAL_RPC:url,T60_REPORT_HASH:verified.sha256,T60_REPORT_TICK:String(valueToTick(verified.valuePerUnit,6,6,true)),T60_REPORT_OBSERVED_AT:String(verified.valuationDate)},timeout:600000,maxBuffer:8*1024*1024,
    })
    expect(stdout).toContain('[PASS] testWrappedMarketJourney()')
    expect(stdout).toContain('0 failed')
  } finally {
    anvil.kill('SIGTERM')
    await rm(work,{recursive:true,force:true})
  }
}, 660000)
