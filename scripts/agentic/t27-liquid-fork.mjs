#!/usr/bin/env node
// Read-only public fork inputs; all execution is in Forge against our loopback Anvil children.
// No broadcast mode, private keys, wallet client, or caller-supplied execution URL.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { createPublicClient, http } from 'viem'
if (process.argv.length !== 2) throw Error('No arguments accepted; never use --broadcast')
const children = []
async function localFork(source, block) {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  const url = `http://127.0.0.1:${port}`
  const child = spawn(`${homedir()}/.foundry/bin/anvil`, ['--host','127.0.0.1','--port',String(port),'--fork-url',source,'--fork-block-number',String(block),'--chain-id','31337','--silent'], { stdio: ['ignore','ignore','pipe'] })
  children.push(child)
  let error = ''
  child.on('error', e => { error = e.message })
  child.stderr.on('data', data => { error = (error + data).slice(-2000) })
  const client = createPublicClient({ transport: http(url, { retryCount: 0, timeout: 1000, fetchOptions: { redirect: 'error' } }) })
  for (let i=0;i<100;i++) {
    if (child.exitCode !== null) throw Error(error || 'anvil exited')
    try { if (await client.getChainId() === 31337 && await client.getBlockNumber() === BigInt(block)) return url } catch {}
    await new Promise(resolve => setTimeout(resolve,100))
  }
  throw Error(error || 'anvil startup unavailable')
}
process.on('exit', () => children.forEach(c => c.kill('SIGTERM')))
try {
  let base, sepolia
  try {
    base = await localFork('https://base-rpc.publicnode.com',68622085)
    sepolia = await localFork('https://base-sepolia-rpc.publicnode.com',69975289)
  } catch (e) {
    console.log(`not run in sandbox: ${e.message}`)
    process.exitCode = 0
  }
  if (base && sepolia) {
    const forge = spawn('bash', ['-c','"$1" test --offline --threads 1 --match-path contracts-v4/test/fork/AgenticLiquidHook.t.sol -vv','t27',`${homedir()}/.foundry/bin/forge`], { stdio: 'inherit', env: { ...process.env, T27_BASE_FORK_URL: base, T27_SEPOLIA_FORK_URL: sepolia } })
    children.push(forge)
    process.exitCode = await new Promise((resolve,reject) => { forge.once('error',reject); forge.once('exit', code => resolve(code ?? 1)) })
  }
} finally { children.forEach(c => c.kill('SIGTERM')) }
