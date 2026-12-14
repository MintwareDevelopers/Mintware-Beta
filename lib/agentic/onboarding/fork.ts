import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { startFork, ForkUnavailable, forge } from '../demo/runtime'
import { deploy, launchFacts } from '../demo/evm'
import { assertLocalForkRpc } from '../chains'
import { digest } from '../ops/store'
import { validateLaunch } from '../launch/validate'
import type { LaunchPackage } from '../launch/types'
import type { BuildEvidence } from './build'
import type { ForkTest } from './types'

/** Starts its own loopback node; never accepts an execution endpoint or broadcast flags. */
export async function testFork(p: LaunchPackage, evidence: BuildEvidence): Promise<ForkTest> {
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  const base = { chainId: p.chainId, launchFingerprint: digest(p), evidence: [] as string[] }
  try {
    if (p.engineKind === 'hookless' && p.poolMode === 'liquid') return { ...base, status: 'not_run', reason: 'Use scripts/agentic/t27-liquid-fork.mjs for the pinned liquid rehearsal; arbitrary package deployment is not implemented.' }
    const owned = p.engineKind === 'owned_pool'
    fork = await startFork(
      owned ? 'https://base-sepolia-rpc.publicnode.com' : 'https://base-rpc.publicnode.com',
      owned ? 69975289 : 68622085,
    )
    assertLocalForkRpc(fork.url)
    if (!evidence.dossier) throw Error('missing_validation_dossier')
    if (p.engineKind === 'hookless') {
      const reads = await launchFacts(fork, p)
      const checked = validateLaunch(p, evidence.dossier, reads, reads.timestamp, 'pre_signoff')
      if (!checked.ok) throw Error(checked.reasons.join(', '))
      const deployed = await deploy(fork, p)
      return {
        ...base,
        status: 'passed',
        block: reads.block,
        reason:
          'Local Base fork: demo deploy, immutable/getter verification, deposit and liquidity deployment passed.',
        evidence: [deployed.engine, deployed.verification.codeHash, ...deployed.hashes],
      }
    }
    // The T4 harness consumes its existing fixture; refuse arbitrary packages rather than attest the wrong settings.
    const { landPackage } = await import('../../../evals/agentic/launch/land-note')
    if (digest(p) !== digest(landPackage)) throw Error('owned_fork_harness_package_mismatch')
    // The legacy T4 harness asserts its source chain ID. Change only our own local node's
    // reported ID; transport remains the loopback node created above (no public sends).
    await fork.client.request({ method: 'anvil_setChainId' as never, params: [p.chainId] as never })
    if ((await fork.client.getChainId()) !== p.chainId)
      throw Error('local_source_chain_emulation_failed')
    const result = await promisify(execFile)(
      'bash',
      [
        '-c',
        '"$1" test --offline --match-path contracts-v4/test/fork/AgenticLandNoteOwnedPool.t.sol -vv',
        'onboarding-forge',
        forge,
      ],
      {
        env: { ...process.env, BASE_SEPOLIA_RPC_URL: fork.url },
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
      },
    )
    if (!/6 passed/.test(result.stdout)) throw Error('owned_fork_did_not_run_all_six_tests')
    return {
      ...base,
      status: 'passed',
      block: '69975289',
      reason: 'Local Base Sepolia fork: existing T4 harness passed all six package tests.',
      evidence: ['contracts-v4/test/fork/AgenticLandNoteOwnedPool.t.sol'],
    }
  } catch (error) {
    return {
      ...base,
      status: error instanceof ForkUnavailable ? 'not_run' : 'failed',
      reason:
        error instanceof ForkUnavailable
          ? `not run in sandbox: ${error.message}`
          : `${String(error)}${
              error && typeof error === 'object' && 'stdout' in error
                ? `\n${String(error.stdout).slice(-6000)}`
                : ''
            }`,
    }
  } finally {
    await fork?.close()
  }
}
