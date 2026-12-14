import { it, expect } from 'vitest'
import { localInboxProof } from './governance-local'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { startFork, ForkUnavailable, forge } from '../../lib/agentic/demo/runtime'
it.skipIf(process.env.AGENTIC_GOVERNANCE_FORK !== 'true')('T29 canonical Safe handover and rotation drills on owned local fork', async context => {
  let fork:Awaited<ReturnType<typeof startFork>>|undefined
  try {
    fork=await startFork('https://base-sepolia-rpc.publicnode.com',69975289)
    const run=promisify(execFile)
    const env={...process.env,T29_LOCAL_FORK_URL:fork.url.replace(/\/$/,''),ANTHROPIC_API_KEY:'',DEPLOYER_PRIVATE_KEY:''}
    const {stdout}=await run('bash',['-c','"$1" test --offline --threads 1 --match-path contracts-v4/test/fork/AgenticGovernance.t.sol -vv','t29',forge],{env,timeout:240000,maxBuffer:8*1024*1024})
    expect(stdout).toContain('4 tests passed, 0 failed, 0 skipped')
    const dry=await run('bash',['-c','"$1" script contracts-v4/script/agentic/GovernanceHandover.s.sol:GovernanceHandover --rpc-url "$2"','t29',forge,fork.url],{env,timeout:180000,maxBuffer:8*1024*1024})
    expect(dry.stdout).toContain('SIMULATED governance Safe')
    await localInboxProof(fork)
  } catch(error) {
    if(error instanceof ForkUnavailable) {context.skip(`not run in sandbox: ${error.message}`);return}
    throw error
  } finally {await fork?.close()}
},480000)
